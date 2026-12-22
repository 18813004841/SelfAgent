"""Shared build templates. Only the saved mode determines the execution target."""
import base64
import json
import os
import re
import sqlite3
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from urllib import error, parse, request

from core import jenkins_account, jenkins_permissions, storage
from core.jenkins import NoRedirect, url_for, require_approved

SECRET = re.compile(r'password|passwd|secret|credential|token|private.?key|api.?key|密码|密钥|口令', re.I)
KINDS = {'StringParameterDefinition': 'string', 'BooleanParameterDefinition': 'boolean',
         'ChoiceParameterDefinition': 'choice', 'TextParameterDefinition': 'text'}


def target(url):
    if not isinstance(url, str):
        raise ValueError('请填写 Jenkins 地址')
    parts = parse.urlsplit(url.strip())
    with closing(storage.connect()) as db:
        allowed = {url_for(**dict(row)) for row in db.execute('SELECT ip,scheme,port FROM jenkins_servers')}
    base = f'{parts.scheme}://{parts.netloc}/'
    if base not in allowed:
        raise ValueError('请使用 Jenkins 管理中已登记的协议、IP 和端口')
    path = parts.path.strip('/').split('/')
    # Jenkins views only affect navigation. Keep folder jobs and numeric job names.
    number = path.pop() if len(path) % 2 and re.fullmatch('[1-9][0-9]*', path[-1]) else None
    if (not path or len(path) % 2 or path[-2] != 'job'
            or any(p not in ('view', 'job') for p in path[::2])):
        raise ValueError('请粘贴任务地址或具体构建地址，例如 /job/demo/123/')
    names = [parse.unquote(p) for p in path[1::2]]
    if any(not n or n in ('.', '..') or re.search(r'[/\\%\x00-\x1f]', n) for n in names):
        raise ValueError('任务路径无效')
    jobs = [n for kind, n in zip(path[::2], names) if kind == 'job']
    return base, base + ''.join('job/' + parse.quote(n, safe='') + '/' for n in jobs), number


class JenkinsNotFound(RuntimeError):
    pass


def exchange(base, url, values=None, *, stopping=False):
    if not url.startswith(base):
        raise ValueError('Jenkins 请求地址与登记地址不符')
    user, token = os.getenv('JENKINS_BUILD_USERNAME'), os.getenv('JENKINS_BUILD_TOKEN')
    dedicated = bool(user or token or os.getenv('JENKINS_BUILD_HOSTS')) and not jenkins_account.configured()
    if dedicated:
        hosts = os.getenv('JENKINS_BUILD_HOSTS', '').split(',')
        if not user or not token or parse.urlsplit(base).netloc not in [h.strip() for h in hosts]:
            raise ValueError('请检查构建账号、API Token 和 JENKINS_BUILD_HOSTS 中的 IP:端口')
    else:
        require_approved(base)
        user, token = jenkins_permissions._credentials()
    headers = {'Authorization': 'Basic ' + base64.b64encode(f'{user}:{token}'.encode()).decode()}
    data = None if values is None else parse.urlencode(values).encode()
    opener = request.build_opener(NoRedirect, request.ProxyHandler({}), request.HTTPCookieProcessor())
    try:
        if values is not None and not dedicated:
            crumb_url = base + 'crumbIssuer/api/json'
            with opener.open(request.Request(crumb_url, headers=headers), timeout=5) as response:
                crumb = json.loads(response.read(65536))
            if not isinstance(crumb, dict) or not crumb.get('crumbRequestField') or not crumb.get('crumb'):
                raise RuntimeError('无法获取 Jenkins 防伪令牌，未提交构建')
            headers[crumb['crumbRequestField']] = crumb['crumb']
        with opener.open(request.Request(url, data=data, headers=headers), timeout=10) as response:
            if stopping:
                return
            if values is not None:
                if response.status != 201:
                    raise RuntimeError('未确认入队，请到 Jenkins 核对后再操作')
                path = parse.urlsplit(response.headers.get('Location', '')).path
                return base + path.lstrip('/') if re.fullmatch(r'/queue/item/\d+/?', path) else ''
            result = json.loads(response.read(4 * 1024 * 1024))
            if not isinstance(result, dict):
                raise ValueError()
            return result
    except error.HTTPError as exc:
        # Jenkins redirects back to the UI after a stop. Never follow it with credentials.
        if stopping and exc.code in (302, 303):
            location = parse.urlsplit(exc.headers.get('Location', '')).path
            if location and 'login' not in location.split('/'):
                return
        if exc.code == 404:
            raise JenkinsNotFound('Jenkins 返回 HTTP 404，请检查任务地址') from None
        raise RuntimeError(f'Jenkins 返回 HTTP {exc.code}，请检查任务地址和构建账号权限') from None
    except (OSError, ValueError):
        raise RuntimeError('Jenkins 请求失败，请核对连接和队列，避免重复提交') from None


def inspect_job(url):
    base, job, number = target(url)
    tree = 'buildable,property[parameterDefinitions[name,type,choices,defaultParameterValue[value]]]'
    info = exchange(base, job + 'api/json?tree=' + tree)
    if not info.get('buildable'):
        raise ValueError('任务已禁用或不可构建')
    history = {}
    if number:
        run = exchange(base, job + number + '/api/json?tree=actions[parameters[name,value]]')
        history = {v['name']: v.get('value') for a in run.get('actions', []) if a
                   for v in a.get('parameters', []) if v.get('name')}
        if not history:
            raise ValueError('这次构建没有可录入的参数')
    fields = []
    skipped = []
    for prop in info.get('property', []):
        for definition in prop.get('parameterDefinitions', []):
            name = definition['name']
            kind = KINDS.get(definition.get('_class', '').split('.')[-1] or definition.get('type'))
            if not kind or SECRET.search(name):
                skipped.append(name)
                continue
            default = (definition.get('defaultParameterValue') or {}).get('value')
            value = history.get(name, default)
            if kind == 'boolean':
                value = str(value or False).lower()
            else:
                value = '' if value is None else str(value)
            choices = definition.get('choices', []) if kind == 'choice' else []
            if kind == 'choice' and value not in choices:
                raise ValueError(f'{name} 的历史值已失效，请改用任务地址录入')
            fields.append(dict(name=name, kind=kind, choices=choices, value=value, allowEmpty=False,
                               required=bool(re.search('version|版本', name, re.I))))
    if not fields:
        raise ValueError('任务没有可用的普通参数')
    return dict(url=job, fields=fields, skipped=skipped)


def validate(mode, values):
    if not isinstance(mode, dict) or not isinstance(mode.get('fields'), list):
        raise ValueError('请先录入构建参数')
    current = inspect_job(mode.get('url'))
    saved = mode['fields']
    if len(saved) != len(current['fields']) or not isinstance(values, dict):
        raise ValueError('参数已变化，请重新录入')
    result = {}
    for field, old in zip(current['fields'], saved):
        name = field['name']
        if not isinstance(old, dict) or any(old.get(k) != field[k] for k in ('name', 'kind', 'choices')):
            raise ValueError('任务参数定义已变化，请重新录入')
        required = old.get('required')
        allow_empty = old.get('allowEmpty', False)
        if not isinstance(allow_empty, bool):
            raise ValueError(f'请检查 {name} 的可为空设置')
        value = values.get(name)
        if not isinstance(required, bool) or not isinstance(value, str) or len(value) > 65536:
            raise ValueError(f'请检查 {name} 的值')
        if field['kind'] == 'boolean' and value not in ('true', 'false'):
            raise ValueError(f'{name} 必须为布尔值')
        if field['kind'] == 'choice' and value not in field['choices']:
            raise ValueError(f'{name} 选项无效')
        field.update(value=value, required=required, allowEmpty=allow_empty)
        result[name] = value
    if set(result) != set(values):
        raise ValueError('存在未登记的参数')
    return current


def cards():
    with closing(storage.connect()) as db:
        return [dict(json.loads(r['payload']), id=r['id'], revision=r['revision'], name=r['name'])
                for r in db.execute('SELECT * FROM jenkins_build_cards ORDER BY name')]


def save(body):
    name, aliases, modes = (body.get(k) for k in ('name', 'aliases', 'modes'))
    if not isinstance(name, str) or not name.strip() or not isinstance(aliases, str):
        raise ValueError('请填写卡片名称和有效别名')
    group = body.get('group', '')
    if not isinstance(group, str) or len(group.strip()) > 64 or '\n' in group or '\r' in group:
        raise ValueError('卡片分组须为不超过 64 个字符的单行文本')
    if not isinstance(modes, dict) or not modes or set(modes) - {'test', 'release'}:
        raise ValueError('请至少录入一种打包模式')
    cleaned = {}
    for key, mode in modes.items():
        if not isinstance(mode, dict) or not isinstance(mode.get('fields'), list):
            raise ValueError('卡片格式无效')
        if any(not isinstance(f, dict) or not isinstance(f.get('name'), str) for f in mode['fields']):
            raise ValueError('参数格式无效')
        cleaned[key] = validate(mode, {f['name']: f.get('value') for f in mode['fields']})
    if body.get('id') and (not isinstance(body['id'], str) or type(body.get('revision')) is not int):
        raise ValueError('卡片版本无效')
    payload = json.dumps(dict(aliases=aliases, group=group.strip(), modes=cleaned), ensure_ascii=False)
    try:
        with closing(storage.connect()) as db, db:
            if body.get('id'):
                changed = db.execute('UPDATE jenkins_build_cards SET name=?,payload=?,revision=revision+1 '
                                     'WHERE id=? AND revision=?',
                                     (name.strip(), payload, body['id'], body.get('revision')))
                if not changed.rowcount:
                    raise ValueError('卡片已被修改，请刷新后重新编辑')
            else:
                db.execute('INSERT INTO jenkins_build_cards VALUES (?,?,1,?)',
                           (uuid.uuid4().hex, name.strip(), payload))
    except sqlite3.IntegrityError:
        raise ValueError('卡片名称已存在') from None
    return cards()


def history(before=None):
    if before is not None and not re.fullmatch(r'[1-9][0-9]{0,17}', before):
        raise ValueError('历史记录位置无效')
    with closing(storage.connect()) as db:
        rows = db.execute(
            'SELECT * FROM jenkins_build_history WHERE id < ? ORDER BY id DESC LIMIT 21',
            (int(before) if before else 2**63 - 1,)).fetchall()
    return dict(items=[dict(row) for row in rows[:20]], more=len(rows) > 20)


def _poll(item):
    base, job, _ = target(item['job'])
    queue_id = item['queue_id']
    number = item['build_number']
    if not number:
        try:
            queue = exchange(base, f'{base}queue/item/{queue_id}/api/json?tree=cancelled,executable[number]')
        except JenkinsNotFound:
            # Jenkins expires queue entries shortly after the run starts.
            recent = exchange(base, job + 'api/json?tree=builds[number,queueId]{0,100}')
            number = next((b['number'] for b in recent['builds'] if b.get('queueId') == queue_id), None)
            if not number:
                return
        else:
            if queue.get('cancelled'):
                item.update(result='CANCELLED', finished_at=int(time.time()))
                return
            number = (queue.get('executable') or {}).get('number')
            if not number:
                item['state'] = 'QUEUED'
                return
    if type(number) is not int or number < 1:
        return
    build = exchange(base, f'{job}{number}/api/json?tree=queueId,building,result,timestamp,duration,estimatedDuration')
    if build.get('queueId') != queue_id:
        return
    item['build_number'] = number
    start = build['timestamp']
    if build.get('building'):
        elapsed = max(0, int(time.time() * 1000) - start)
        estimate = build.get('estimatedDuration') or 0
        item.update(state='RUNNING', elapsed=elapsed // 1000,
                    percent=min(99, elapsed * 100 // estimate) if estimate > 0 else None)
    elif build.get('result'):
        item.update(result=build['result'], finished_at=(start + build['duration']) // 1000)


def _track(item):
    item['state'] = 'UNKNOWN'
    if item['result'] or not item['queue_id']:
        return item
    previous = item['build_number']
    try:
        _poll(item)
    except (ValueError, RuntimeError, KeyError, TypeError, OSError, AttributeError):
        return item
    if item['result'] or item['build_number'] != previous:
        with closing(storage.connect()) as db, db:
            db.execute('UPDATE jenkins_build_history SET build_number=?,result=?,finished_at=? '
                       'WHERE id=? AND result IS NULL',
                       (item['build_number'], item['result'], item['finished_at'], item['id']))
    return item


def progress():
    cutoff = int(time.time()) - 600
    with closing(storage.connect()) as db:
        items = [dict(r) for r in db.execute(
            """SELECT * FROM jenkins_build_history WHERE queue_id IS NOT NULL
               AND submitted_at >= strftime('%Y-%m-%dT%H:%M:%SZ','now','-48 hours')
               AND (finished_at IS NULL OR finished_at >= ?) ORDER BY id DESC""", (cutoff,))]
    with ThreadPoolExecutor(max_workers=6) as pool:
        return [dict(i, state=i['result'] or i['state']) for i in pool.map(_track, items)
                if i['finished_at'] is None or i['finished_at'] >= cutoff]


def stop(body, user):
    record_id, state = body.get('id'), body.get('state')
    if type(record_id) is not int or not 0 < record_id < 2**63 or state not in ('QUEUED', 'RUNNING'):
        raise ValueError('请选择排队或运行中的构建')
    with closing(storage.connect()) as db:
        item = db.execute('SELECT * FROM jenkins_build_history WHERE id=?', (record_id,)).fetchone()
    if not item or not (user.get('is_admin') or item['username'] == user['username']):
        raise PermissionError('仅构建发起人或管理员可以关闭任务')
    queue_id, number = item['queue_id'], item['build_number']
    if item['result'] or not queue_id or bool(number) != (state == 'RUNNING'):
        raise RuntimeError('构建状态已变化，请刷新后重试')
    base, job, _ = target(item['job'])
    if state == 'QUEUED':
        queue = exchange(base, f'{base}queue/item/{queue_id}/api/json?tree=id,cancelled,executable[number],task[url]')
        path = parse.urlsplit((queue.get('task') or {}).get('url', '')).path
        if (queue.get('id') != queue_id or queue.get('cancelled') or queue.get('executable')
                or parse.unquote(path).strip('/') != parse.unquote(parse.urlsplit(job).path).strip('/')):
            raise RuntimeError('队列项已变化，请刷新后确认')
        exchange(base, base + 'queue/cancelItem', {'id': queue_id}, stopping=True)
    else:
        build = exchange(base, f'{job}{number}/api/json?tree=queueId,building')
        if build.get('queueId') != queue_id or build.get('building') is not True:
            raise RuntimeError('该构建已结束或队列号不匹配')
        exchange(base, f'{job}{number}/stop', {}, stopping=True)
    return {'message': '已发送取消排队请求' if state == 'QUEUED' else '已发送停止构建请求'}


def _selected_mode(body):
    if body.get('mode') not in ('test', 'release'):
        raise ValueError('请选择测试包或正式包')
    card = next((c for c in cards() if c['id'] == body.get('id')), None)
    if not card or card['revision'] != body.get('revision'):
        raise ValueError('卡片已更新，请刷新后重新确认')
    mode = card['modes'].get(body['mode'])
    if not mode:
        raise ValueError('该卡片未配置所选模式')
    return card, mode


def last_values(body):
    card, mode = _selected_mode(body)
    with closing(storage.connect()) as db:
        row = db.execute('SELECT values_json FROM jenkins_last_parameters '
                         'WHERE card_id=? AND mode=? AND job=?',
                         (card['id'], body['mode'], mode['url'])).fetchone()
    if not row:
        raise ValueError('该任务暂无缓存参数，请先在智能打包中运行一次')
    values = json.loads(row['values_json'])
    fields = mode['fields']
    if set(values) != {f['name'] for f in fields}:
        raise ValueError('任务参数已变化，请手动填写并运行一次')
    for field in fields:
        name = field['name']
        value = values[name]
        if (SECRET.search(name) or not isinstance(value, str)
                or (field['kind'] == 'choice' and value not in field['choices'])
                or (field['kind'] == 'boolean' and value not in ('true', 'false'))):
            raise ValueError('缓存参数已失效，请手动填写并运行一次')
    return dict(values=values)


def run(body, username):
    card, mode = _selected_mode(body)
    values = body.get('values')
    current = validate(mode, values)
    for field in current['fields']:
        if not field['allowEmpty'] and not field['value'].strip():
            raise ValueError(f"请填写 {field['name']}")
    base, job, _ = target(mode['url'])
    queue = exchange(base, job + 'buildWithParameters', values)
    result = {'job': job, 'queue': queue}
    queue_id = int(queue.rstrip('/').rsplit('/', 1)[-1]) if queue else 0
    if not queue_id:
        result['warning'] = '构建已提交，Jenkins 未返回队列号，请前往任务页查询进度。'
    try:
        with closing(storage.connect()) as db, db:
            db.execute('INSERT INTO jenkins_build_history(username,card_id,card_name,mode,job,queue_id) '
                       'VALUES (?,?,?,?,?,?)', (username, card['id'], card['name'], body['mode'], job, queue_id))
            db.execute('INSERT INTO jenkins_last_parameters(card_id,mode,job,values_json) VALUES (?,?,?,?) '
                       'ON CONFLICT(card_id,mode) DO UPDATE SET job=excluded.job,values_json=excluded.values_json',
                       (card['id'], body['mode'], job, json.dumps(values, ensure_ascii=False)))
    except (sqlite3.Error, OSError):
        result['warning'] = '构建已提交，但历史记录和参数缓存保存失败，请勿重复提交。'
    return result
