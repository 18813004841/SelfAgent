import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from types import SimpleNamespace
import time

os.environ["LOCALAPPDATA"] = tempfile.mkdtemp(prefix="selfagent-analysis-")
os.environ.setdefault("WORKBENCH_OUTPUT_DIR", str(Path(tempfile.gettempdir()) / "selfagent-analysis-tests"))
os.environ.setdefault("WORKBENCH_LOG_PATH", str(Path(tempfile.gettempdir()) / "selfagent-analysis-tests" / "logs"))
os.environ.setdefault("LOCAL_WORKBENCH_START_TIMESTAMP", "test")
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from package_error_analysis import pipeline


class AnalysisGraphTests(unittest.TestCase):
    def test_jenkins_account_for_build_link(self):
        url = 'http://127.0.0.1:8080/view/v/job/(Advanced)%20Demo/6630/'
        info = pipeline.parse_input(url)
        base = 'http://127.0.0.1:8080/'
        self.assertEqual(info['jenkins_url'], url)
        with patch('core.jenkins_account.configured', return_value=True), \
             patch('core.jenkins_cards.target', return_value=(base, base + 'job/demo/', '6630')) as target, \
             patch('core.jenkins_cards.exchange', return_value={'number': 6630}) as exchange:
            self.assertEqual(pipeline.resolve_jenkins(info)['build_number'], '6630')
            target.assert_called_once_with(url)
            self.assertTrue(exchange.call_args.args[1].startswith(base + 'job/demo/6630/api/json?'))

    def test_archive_diagnostics_list_paths_and_defaults(self):
        task = {"id": "test", "events": []}
        with patch.object(pipeline, "_save"), patch.object(Path, "resolve", side_effect=FileNotFoundError), \
             patch.dict(os.environ, {"BUILD_PACKAGE_WINDOWS_ROOT": "Z:/KoA"}):
            pipeline._archive_node({"task": task, "info": {"bundle": "1.2"}})
        output = "\n".join(e["message"] for e in task["events"])
        self.assertIn("branch=master（默认", output)
        self.assertIn(str(Path("Z:/KoA/Android/Master/master/1.2.unity.log")), output)
        self.assertIn("1.2.Global.unity.log", output)
        self.assertIn("文件或上级目录不存在", output)

    def test_archive_access_denied_is_distinct(self):
        reasons = []
        with patch.object(Path, "resolve", side_effect=PermissionError):
            self.assertIsNone(pipeline._safe_log_path(Path("Z:/KoA"), Path("Z:/KoA/test.log"), reasons))
        self.assertIn("访问被拒绝", reasons[0])

    def test_missing_worker_parameter_names_only_missing_field(self):
        with self.assertRaisesRegex(RuntimeError, "缺少 worktree_path"):
            pipeline._worker_node({"task": {}, "info": {"target_ip": "10.0.0.1"}})

    def test_worker_errors_are_specific_and_do_not_echo_response(self):
        task = {"id": "test", "events": []}
        state = {"task": task, "info": {"target_ip": "10.0.0.1", "worktree_path": "/project"}}
        cases = [
            ('not-json secret-value', "无效 JSON"),
            ('{"ok":false,"error":"目标 IP 未匹配到唯一且最近在线的 Worker"}', "目标 IP 未匹配"),
            ('{"ok":false,"error":{"token":"secret-value"}}', "MCP 返回未成功状态"),
            ('{"ok":true,"task_id":"bad-id"}', "未返回有效"),
        ]
        for response, expected in cases:
            with self.subTest(expected=expected), patch.object(pipeline, "_save"), \
                 patch("integrations.codex_cli.CodexCliClient.execute", return_value=SimpleNamespace(text=response)):
                with self.assertRaises(RuntimeError) as caught:
                    pipeline._worker_node(state)
                self.assertIn(expected, str(caught.exception))
                self.assertNotIn("secret-value", str(caught.exception))

    def test_graph_persists_failure_reason_in_events_and_error(self):
        task = {"id": "test", "status": "queued", "events": [], "result": {}}
        with patch.object(pipeline, "_load", return_value=task), patch.object(pipeline, "_save"), \
             patch.object(pipeline, "resolve_jenkins", return_value={}), \
             patch.object(pipeline, "_find_mounted_log", return_value=(None, "mounted:not-found；Z:/KoA/test.log：不存在")):
            pipeline._run("test", "bundle: 1.2")
        self.assertEqual(task["status"], "failed")
        self.assertIn("缺少 target_ip、worktree_path", task["error"])
        failures = [e for e in task["events"] if e.get("data", {}).get("phase") == "failed"]
        self.assertIn(task["error"], failures[0]["message"])

    def test_network_and_cli_errors_keep_safe_details(self):
        from urllib.error import HTTPError
        from integrations.codex_cli.client import CodexCliError
        state = {"task": {"id": "test", "events": []}, "info": {"target_ip": "10.0.0.1", "worktree_path": "/project"}}
        cases = [
            (HTTPError("http://secret-value", 403, "secret-value", {}, None), "HTTP 403"),
            (CodexCliError("Codex 检查超时"), "Codex 检查超时"),
            (CodexCliError("Codex 进程失败，退出码 7 secret-value"), "退出码 7"),
        ]
        for error, expected in cases:
            with self.subTest(expected=expected), patch.object(pipeline, "_save"), \
                 patch("integrations.codex_cli.CodexCliClient.execute", side_effect=error):
                with self.assertRaises(RuntimeError) as caught:
                    pipeline._worker_node(state)
                self.assertIn(expected, str(caught.exception))
                self.assertNotIn("secret-value", str(caught.exception))

    def run_task(self, path, responses=None):
        task = {"id": "test", "status": "queued", "events": [], "result": {}}
        calls = []
        def request(url, *args, **kwargs):
            calls.append(url)
            if responses and len(calls) <= len(responses):
                return responses[len(calls) - 1]
            if str(url).endswith('/api/workers'):
                return {"workers": []}
            return {"task": {"status": "failed", "result": {}}}
        prompts = []
        def execute(prompt, *args, **kwargs):
            prompts.append(prompt)
            if "# 本次分析材料" in prompt:
                return SimpleNamespace(text='{"failed_step":"CompileBuildStep","root_cause":"error CS1234: test","evidence":["error CS1234: test"],"suggestion":"修复该编译错误后重新打包"}')
            return SimpleNamespace(text='{"ok": true, "task_id": "task_test"}')
        with patch.object(pipeline, "_load", return_value=task), patch.object(pipeline, "_save"), \
             patch.object(pipeline, "resolve_jenkins", return_value={}), \
             patch.object(pipeline, "_find_mounted_log", return_value=(path, "mounted:test")), \
             patch.object(pipeline, "_json_request", side_effect=request), \
             patch("integrations.codex_cli.CodexCliClient.execute", side_effect=execute), \
             patch.dict(os.environ, {"MACHINE_CONTROL_CENTER": "http://center"}):
            pipeline._run("test", "bundle: 1.2 target_ip: 10.0.0.1 worktree_path: /project")
        task["_prompts"] = prompts
        return task, calls

    def test_archive_skips_worker(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "build.log"
            path.write_text("SDK initialized\nerror CS1234: test", encoding="utf-8")
            task, calls = self.run_task(path)
        self.assertEqual(task["status"], "completed")
        self.assertEqual(task["result"]["failed_step"], "CompileBuildStep")
        self.assertEqual(task["result"]["root_cause"], "error CS1234: test")
        self.assertEqual(task["result"]["evidence"], ["error CS1234: test"])
        self.assertTrue(calls) and all(str(url).endswith("/api/workers") for url in calls)
        self.assertEqual(task["result"]["machine_verification"]["status"], "not_found")
        self.assertTrue(any("machine_control" in prompt for prompt in task["_prompts"]))
        messages = [event["message"] for event in task["events"]]
        for label in ("解析输入和补全参数", "读取归档日志", "分析日志", "验证打包机根因", "保存分析结果"):
            self.assertTrue(any(message.startswith(label + "：开始") for message in messages))
            self.assertTrue(any(message.startswith(label + "：结束") for message in messages))
        self.assertTrue(any("读取打包机日志：已跳过" in message for message in messages))
        self.assertTrue(messages[-1].startswith("保存分析结果：结束"))

    def test_missing_and_empty_archive_fall_back_to_worker(self):
        responses = [
            {"task": {"task_id": "task_test", "machine_id": "worker", "kind": "read_build_log", "created_at": int(time.time()*1000), "payload": {"worktree_path": "/project", "relative_path": "Game/BuildFolder/BuildTemporary/Unity.log"}, "status": "succeeded", "result": {"ok": True, "text": "error CS1234: test"}}},
            {"workers": [{"machine_id": "worker", "meta": {"local_ips": ["10.0.0.1"]}}]},
        ]
        with tempfile.TemporaryDirectory() as directory:
            empty = Path(directory) / "empty.log"
            empty.write_text("", encoding="utf-8")
            for path in (None, empty):
                with self.subTest(path=path):
                    task, calls = self.run_task(path, responses)
                    self.assertEqual(task["status"], "completed")
                    self.assertGreaterEqual(len(calls), 2)
                    self.assertTrue(any("使用在线 Worker" in event["message"] for event in task["events"]))


    def test_verification_updates_result_when_worker_is_found(self):
        responses = [
            {"workers": [{"machine_id": "builder", "status": "online", "meta": {"local_ips": ["10.0.0.1"]}}]},
            {"task": {"task_id": "task_check"}},
            {"task": {"status": "succeeded", "result": {"stdout": "Game/BuildFolder/ProjectTemplate/AndroidProject/fp__background_p.png\n"}}},
        ]
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "build.log"
            path.write_text("error CS1234: test", encoding="utf-8")
            task = {"id": "test", "status": "queued", "events": [], "result": {}}
            with patch.object(pipeline, "_load", return_value=task), patch.object(pipeline, "_save"), \
                 patch.object(pipeline, "resolve_jenkins", return_value={}), \
                 patch.object(pipeline, "_find_mounted_log", return_value=(path, "mounted:test")), \
                 patch.object(pipeline, "_json_request", side_effect=responses), \
                 patch("integrations.codex_cli.CodexCliClient.execute", return_value=SimpleNamespace(text='{"failed_step":"CompileBuildStep","root_cause":"fp__background_p.png duplicated","evidence":["fp__background_p.png"],"suggestion":"修复"}', events=[{"type":"thread.started","thread_id":"session-1"}])):
                pipeline._run("test", "bundle: 1.2 target_ip: 10.0.0.1 worktree_path: /project")
        self.assertEqual(task["status"], "completed")
        self.assertEqual(task["result"]["machine_verification"]["status"], "verified")
        self.assertEqual(task["result"]["machine_verification"]["machine_id"], "builder")

    def test_verification_failure_keeps_log_result(self):
        from urllib.error import URLError
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "build.log"
            path.write_text("error CS1234: test", encoding="utf-8")
            task = {"id": "test", "status": "queued", "events": [], "result": {}}
            with patch.object(pipeline, "_load", return_value=task), patch.object(pipeline, "_save"), \
                 patch.object(pipeline, "resolve_jenkins", return_value={}), \
                 patch.object(pipeline, "_find_mounted_log", return_value=(path, "mounted:test")), \
                 patch.object(pipeline, "_json_request", side_effect=URLError("offline")), \
                 patch("integrations.codex_cli.CodexCliClient.execute", return_value=SimpleNamespace(text='{"failed_step":"CompileBuildStep","root_cause":"error CS1234: test","evidence":["error CS1234: test"],"suggestion":"修复"}', events=[])):
                pipeline._run("test", "bundle: 1.2 target_ip: 10.0.0.1 worktree_path: /project")
        self.assertEqual(task["status"], "completed")
        self.assertEqual(task["result"]["failed_step"], "CompileBuildStep")
        self.assertEqual(task["result"]["machine_verification"]["status"], "unavailable")

    def test_no_log_fails_task(self):
        task, _ = self.run_task(None, [{"workers": []}])
        self.assertEqual(task["status"], "failed")
        self.assertIn("通过 Codex 和中央服务器 MCP", task["error"])
        self.assertTrue(any("读取打包机日志：结束，执行失败" in event["message"] for event in task["events"]))

    def test_rejects_mismatched_remote_task(self):
        responses = [
            {"task": {"task_id": "task_test", "machine_id": "other", "kind": "read_build_log", "created_at": int(time.time()*1000), "payload": {"worktree_path": "/project", "relative_path": "Game/BuildFolder/BuildTemporary/Unity.log"}, "status": "succeeded", "result": {"ok": True, "text": "wrong log"}}},
            {"workers": [{"machine_id": "worker", "meta": {"local_ips": ["10.0.0.1"]}}]},
        ]
        task, _ = self.run_task(None, responses)
        self.assertEqual(task["status"], "failed")
        self.assertNotIn("failed_step", task["result"])

    def test_parse_quoted_windows_worktree(self):
        info = pipeline.parse_input('target_ip: 10.0.0.1 worktree_path: "C:\\Build Jobs\\Game"')
        self.assertEqual(info["worktree_path"], "C:\\Build Jobs\\Game")

    def test_parse_jenkins_report_labels(self):
        text = """报告: Android Master 25.4.2000009.6711 opt/mini_to_normal
Jenkins IP:10.0.27.169
WorkTreePath:/Users/kingsgroup/Projects/base/android/koa_android_mini_hybrid"""
        info = pipeline.parse_input(text)
        self.assertEqual(info["platform"], "Android")
        self.assertEqual(info["branch"], "opt/mini_to_normal")
        self.assertEqual(info["bundle"], "25.4.2000009.6711")
        self.assertEqual(info["target_ip"], "10.0.27.169")
        self.assertEqual(info["worktree_path"], "/Users/kingsgroup/Projects/base/android/koa_android_mini_hybrid")

    def test_parse_report_info_label(self):
        info = pipeline.parse_input("报告信息: Android Master 25.4.22.207 patch/v25.4.0")
        self.assertEqual(info["platform"], "Android")
        self.assertEqual(info["branch"], "patch/v25.4.0")
        self.assertEqual(info["bundle"], "25.4.22.207")

    def test_parse_windows_report_and_ignore_resource_bundle_version(self):
        info = pipeline.parse_input("""报告: StandaloneWindows64 Master 25.4.40.515 opt/pc_hybrid
Jenkins IP:10.0.27.224
WorkTreePath:E:/Projects/base/windows/pc_hybrid
资源BundleVersion:25.4.40.515.12070931""")
        self.assertEqual(info["platform"], "StandaloneWindows64")
        self.assertEqual(info["bundle"], "25.4.40.515")
        self.assertEqual(info["branch"], "opt/pc_hybrid")
        self.assertEqual(info["target_ip"], "10.0.27.224")

    def test_no_failure_signal_is_not_diagnosed_as_sdk(self):
        result = pipeline._analyse_log("SDK initialized\nGradle started", {})
        self.assertEqual(result["failed_step"], "未识别")

    def test_analysis_returns_build_step_root_cause_machine_and_suggestion(self):
        log = """Running Build Step 'BuildAssetBundleBuildStep'\nAssets/_Script/General/GameEngine.cs(731,48): error CS0246: type could not be found\nError Happened While Running Build Step 'BuildAssetBundleBuildStep'"""
        result = pipeline._analyse_log(log, {"target_ip": "10.0.27.169", "worktree_path": "/project"})
        self.assertEqual(result["build_step"], "BuildAssetBundleBuildStep")
        self.assertEqual(result["failed_step"], "BuildAssetBundleBuildStep")
        self.assertEqual(result["cause_category"], "C#编译")
        self.assertIn("error CS0246", result["failure_reason"])
        self.assertEqual(result["machine_ip"], "10.0.27.169")
        self.assertTrue(result["repair_suggestion"])

    def test_warnings_are_not_failure_reason(self):
        log = """Error Happened While Running Build Step 'UploadAssetBundleBuildStep' : failed\nwarning CS0108: hides inherited member\n"""
        result = pipeline._analyse_log(log, {})
        self.assertEqual(result["failed_step"], "UploadAssetBundleBuildStep")
        self.assertTrue(any("warning CS0108" in item for item in result["warnings"]))
        self.assertNotIn("warning CS0108", result["failure_reason"])


if __name__ == "__main__":
    unittest.main()
