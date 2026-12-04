"""Administrator-only maintenance history and rollback API."""
from intelligent_maintenance import service
from . import router
from .logging import get_logger
from urllib.parse import parse_qs, urlsplit

logger = get_logger('intelligent_maintenance')
BASE = '/api/server-maintenance/intelligent'


@router.route('GET', BASE)
@router.route('POST', BASE + '/*')
def handle(ctx):
    request = ctx.request
    if not request.current_user or not request.current_user.get('is_admin'):
        request.send_json(403, {'ok': False, 'error': '仅管理员可使用智能维护'})
        return True
    if ctx.method == 'GET':
        query = parse_qs(urlsplit(getattr(request, 'path', ctx.path)).query)
        try:
            offset = int(query.get('offset', ['0'])[0])
            data = service.history(offset)
        except ValueError:
            request.send_json(400, {'ok': False, 'error': 'offset 必须为非负整数'})
            return True
        request.send_json(200, {'ok': True, **data})
        return True
    if request.command != 'POST' or request.headers.get('X-Workbench-Action') != 'intelligent-maintenance':
        raise ValueError('无效的维护请求')
    if ctx.path == BASE + '/settings':
        if not isinstance(ctx.body, dict) or set(ctx.body) != {'enabled'}:
            raise ValueError('需要 enabled 参数')
        service.set_enabled(ctx.body['enabled'])
    elif ctx.path.endswith('/rollback'):
        key = ctx.path[len(BASE) + 1:-len('/rollback')]
        if len(key) != 32 or any(c not in '0123456789abcdef' for c in key) or ctx.body != {}:
            raise ValueError('无效的维护记录或参数')
        service.rollback(key)
    else:
        request.send_json(404, {'ok': False, 'error': '维护接口不存在'})
        return True
    request.send_json(200, {'ok': True})
    return True
