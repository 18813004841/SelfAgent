"""Jenkins management routes."""
import sys
from urllib.parse import parse_qs, urlsplit
from . import router
from .logging import get_logger
from core import jenkins

logger = get_logger('jenkins', 'jenkins')


@router.route('GET', '/api/jenkins/account')
@router.route('POST', '/api/jenkins/account')
def account_view(ctx):
    from core import jenkins_account
    user = ctx.request.current_user
    if not user.get('is_admin'):
        ctx.request.send_json(403, {'ok': False, 'error': '仅管理员可管理 Jenkins 服务账号'})
        return True
    try:
        if ctx.method == 'POST':
            if not isinstance(ctx.body, dict) or ctx.request.headers.get_content_type() != 'application/json':
                raise ValueError('请使用 JSON 提交账号配置')
            account = jenkins_account.save(ctx.body)
            logger.info('jenkins.account.saved user=%s', user.get('id'))
        else:
            account = jenkins_account.describe()
        ctx.request.send_json(200, {'ok': True, 'account': account})
    except ValueError as exc:
        logger.warning('jenkins.account.failed user=%s', user.get('id'))
        ctx.request.send_json(400, {'ok': False, 'error': str(exc)})
    return True


@router.route('GET', '/api/jenkins/cards', '/api/jenkins/cards/history', '/api/jenkins/cards/progress')
@router.route('POST', '/api/jenkins/cards/import', '/api/jenkins/cards/save', '/api/jenkins/cards/run',
              '/api/jenkins/cards/stop', '/api/jenkins/cards/last-values')
def cards_view(ctx):
    from core import jenkins_cards
    from core.permissions import role_at_least
    action = ctx.path.rsplit('/', 1)[-1]
    user = ctx.request.current_user
    editable = role_at_least(user, 'developer') or user.get('is_admin', False)
    if action in ('import', 'save') and not editable:
        ctx.request.send_json(403, {'ok': False, 'error': '仅开发者及管理员可编辑打包卡片'})
        return True
    try:
        if not isinstance(ctx.body, dict):
            raise ValueError('请提交 JSON 对象')
        if action == 'cards':
            data = dict(cards=jenkins_cards.cards(), editable=editable)
        elif action == 'progress':
            data = dict(items=jenkins_cards.progress())
        elif action == 'history':
            query = parse_qs(urlsplit(ctx.request.path).query, keep_blank_values=True)
            data = jenkins_cards.history(query.get('before', [None])[0])
        elif action == 'import':
            data = dict(mode=jenkins_cards.inspect_job(ctx.body.get('url')))
        elif action == 'save':
            data = dict(cards=jenkins_cards.save(ctx.body))
        elif action == 'stop':
            data = jenkins_cards.stop(ctx.body, user)
        elif action == 'last-values':
            data = jenkins_cards.last_values(ctx.body)
        elif action == 'run':
            data = jenkins_cards.run(ctx.body, user['username'])
            if data.get('warning'):
                logger.warning('jenkins.cards.history.failed user=%s card=%s', user.get('id'), ctx.body.get('id'))
        logger.info('jenkins.cards.end action=%s user=%s card=%s', action, user.get('id'), ctx.body.get('id'))
        ctx.request.send_json(200, dict(ok=True, **data))
    except PermissionError as exc:
        ctx.request.send_json(403, dict(ok=False, error=str(exc)))
    except (ValueError, RuntimeError) as exc:
        logger.warning('jenkins.cards.failed action=%s user=%s', action, user.get('id'))
        ctx.request.send_json(400 if isinstance(exc, ValueError) else 409, dict(ok=False, error=str(exc)))
    return True

@router.route('POST', '/api/jenkins/last-completed')
def last_completed_view(ctx):
    logger.info('jenkins.last_completed.begin')
    try:
        result = jenkins.last_completed(ctx.body)
    except Exception:
        logger.warning('jenkins.last_completed.failed')
        raise
    logger.info('jenkins.last_completed.end')
    ctx.request.send_json(200, {'ok': True, 'build': result})
    return True

@router.route('GET', '/api/jenkins')
def list_view(ctx):
    server = sys.modules.get('server') or sys.modules['__main__']
    ctx.request.send_json(200, {'ok': True, 'servers': jenkins.list_servers(server.CENTER_PORT)})
    return True

@router.route('POST', '/api/jenkins/save', '/api/jenkins/delete')
def change_view(ctx):
    action = 'delete' if ctx.path.endswith('/delete') else 'save'
    logger.info('jenkins.%s.begin', action)
    try:
        if action == 'save':
            jenkins.save(ctx.body, admin=bool(ctx.request.current_user.get('is_admin')))
        else:
            jenkins.delete(ctx.body)
    except Exception:
        logger.warning('jenkins.%s.failed', action)
        raise
    logger.info('jenkins.%s.end', action)
    ctx.request.send_json(200, {'ok': True})
    return True

@router.route('POST', '/api/jenkins/register')
def register_view(ctx):
    from core.jenkins_signup import register_accounts
    logger.info('jenkins.register.begin')
    try:
        results = register_accounts(ctx.body)
    except Exception:
        logger.warning('jenkins.register.failed')
        raise
    logger.info('jenkins.register.end count=%s', len(results))
    ctx.request.send_json(200, {'ok': True, 'results': results})
    return True

@router.route('POST', '/api/jenkins/permissions/search', '/api/jenkins/permissions/save', '/api/jenkins/permissions/profiles', '/api/jenkins/permissions/catalog')
def permissions_view(ctx):
    from core import jenkins_permissions
    if ctx.path.endswith('/search'):
        result = jenkins_permissions.search(ctx.body)
        ctx.request.send_json(200, {'ok': True, 'results': result})
    elif ctx.path.endswith('/catalog'):
        result = jenkins_permissions.catalog()
        ctx.request.send_json(200, {'ok': True, 'results': result})
    elif ctx.path.endswith('/profiles'):
        result = jenkins_permissions.profiles(ctx.body)
        ctx.request.send_json(200, {'ok': True, 'result': result})
    else:
        result = jenkins_permissions.save(ctx.body)
        ctx.request.send_json(200, {'ok': True, 'result': result})
    return True
