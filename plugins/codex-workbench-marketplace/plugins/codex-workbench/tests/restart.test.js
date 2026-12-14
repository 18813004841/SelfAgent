const {test} = require('node:test');
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const {restart} = require('../features/restart');

function fake(status) {
  return (command, args, options) => {
    assert.equal(command, 'powershell.exe');
    const staged = args[args.indexOf('-File') + 1];
    assert.equal(staged, path.join(path.dirname(args[args.indexOf('-StatusFile') + 1]), 'restart-codex.ps1'));
    assert.deepEqual(fs.readFileSync(staged), fs.readFileSync(path.resolve(__dirname, '../restart-codex.ps1')));
    assert.ok(!options.detached);
    assert.equal(options.stdio, 'ignore');
    assert.ok(args.includes('-Schedule'));
    const file = args[args.indexOf('-StatusFile') + 1];
    const child = new EventEmitter();
    child.unref = () => {};
    child.kill = () => {};
    if (status) fs.writeFileSync(file, status);
    else process.nextTick(() => child.emit('exit', 1));
    return child;
  };
}

test('restart reads readiness from the background helper status file', async () => {
  assert.match((await restart({platform: 'win32', checkOnly: true, spawn: fake('\uFEFFREADY')})).message, /已就绪/);
});
test('restart reports preflight, early exit and platform errors', async () => {
  await assert.rejects(restart({platform: 'linux'}), /Windows/);
  await assert.rejects(restart({platform: 'win32', spawn: fake('ERROR: CIM denied')}), /CIM denied/);
  await assert.rejects(restart({platform: 'win32', spawn: fake()}), /退出码 1/);
});
