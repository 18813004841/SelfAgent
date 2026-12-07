const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const test = require('node:test');
const { ProfilerCli } = require('../features/profiler-cli');

test('Profiler CLI waits for registration before requesting cancellation', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'selfagent-profiler-'));
  const cli = new ProfilerCli(root);
  await fs.mkdir(path.dirname(cli.script), { recursive: true });
  await fs.writeFile(cli.script, [
    'import argparse, json, sys, time',
    'from pathlib import Path',
    'parser = argparse.ArgumentParser()',
    'for arg in ("marker", "timeout", "id", "cancel"): parser.add_argument("--" + arg)',
    'args = parser.parse_args()',
    'signal = Path(args.cancel or args.id)',
    'if args.cancel:',
    '    assert signal.with_suffix(".ready").exists()',
    '    signal.touch()',
    'else:',
    '    time.sleep(0.1)',
    '    signal.with_suffix(".ready").touch()',
    '    print("Profiler watch ID: " + args.id, file=sys.stderr, flush=True)',
    '    print("Profiler watch registered", file=sys.stderr, flush=True)',
    '    for _ in range(100):',
    '        if signal.exists():',
    '            print(json.dumps({"id": args.id, "status": "cancelled"}))',
    '            sys.exit(1)',
    '        time.sleep(0.02)',
    '    sys.exit(2)',
  ].join('\n'));

  try {
    assert.equal(cli.start({ marker: '--marker name 中文' }).status, 'starting');
    assert.throws(() => cli.start({ marker: 'other' }), /已有监听/);
    const requested = await cli.cancel();
    assert.ok(['cancelling', 'cancelled'].includes(requested.status));
    for (let attempt = 0; attempt < 100 && !cli.status().done; attempt++) await delay(20);
    assert.equal(cli.status().status, 'cancelled');
    assert.equal(cli.status().result.id, requested.id);
  } finally {
    await cli.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});
