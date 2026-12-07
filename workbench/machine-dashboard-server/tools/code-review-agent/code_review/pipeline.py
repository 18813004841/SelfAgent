from __future__ import annotations

import json
import hashlib
import os
import logging
from logging.handlers import RotatingFileHandler
import re
import time
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Callable

from .checks import classify_skill_rules, model_skill_rules, run_compile, run_local_checkers, unity_runtime_findings
from .config import ReviewConfig
from .git import GitRepository
from .feishu import notify
from .model_service import LocalModelClient, ModelServiceError
from .codex_runner import CodexRunner, CodexRunnerError
from .models import CheckResult, Finding, format_elapsed_time
from .rules import load_matching

logger = logging.getLogger("code-review.pipeline")
if not logger.handlers:
    logger.setLevel(logging.INFO)
    default_data = Path(os.environ.get("LOCALAPPDATA") or os.environ.get("XDG_DATA_HOME") or Path.home() / ".local" / "share") / "LocalWorkbench" / "output" / "code-review"
    log_dir = Path(os.environ.get("WORKBENCH_CODE_REVIEW_LOG_DIR", str(default_data / "logs"))).expanduser()
    log_dir.mkdir(parents=True, exist_ok=True)
    handler = logging.StreamHandler()
    handler.setFormatter(logging.Formatter("%(asctime)s [feature=code-review] %(levelname)s %(message)s"))
    logger.addHandler(handler)
    file_handler = RotatingFileHandler(
        log_dir / "pipeline.log",
        maxBytes=int(os.environ.get("WORKBENCH_CODE_REVIEW_LOG_MAX_BYTES", str(5 * 1024 * 1024))),
        backupCount=int(os.environ.get("WORKBENCH_CODE_REVIEW_LOG_BACKUP_COUNT", "5")),
        encoding="utf-8",
    )
    file_handler.setFormatter(logging.Formatter("%(asctime)s [feature=code-review] %(levelname)s %(message)s"))
    logger.addHandler(file_handler)
    logger.propagate = False


MODEL_OUTPUT_CONTRACT = (
    "只报告相对基线新增或修改的代码行，旧代码仅作上下文；只输出一个 JSON 对象，不要输出 Markdown、解释或代码块。"
    "结构必须是 {\"findings\":[{\"severity\":\"critical|high|medium|low\",\"message\":\"具体问题，不能为空\",\"file\":\"仓库相对路径或 null\",\"line\":1,\"rule\":\"对应 Skill 条款或 null\",\"suggestion\":\"修改建议或 null\",\"confidence\":0.0}],\"open_questions\":[\"字符串\"],\"test_gaps\":[\"字符串\"]}。"
    "没有问题时 findings 使用空数组。每条问题必须使用 message 字段，不能改用 title、description 或其他字段名。"
    "严重程度统一标准：low 是主要影响可读性或维护且无明确运行影响；medium 是特定条件下可能造成局部功能或性能问题；high 是有明确证据的严重功能故障或大范围影响；critical 是有明确证据的大范围数据丢失或重大安全后果。仅凭可能性不要夸大等级。"
)


class ReviewPipeline:
    def __init__(self, config: ReviewConfig, progress: Callable[..., None] | None = None, log: Callable[..., None] | None = None, cancel: Callable[[], bool] | None = None, notification_attempted: Callable[[], None] | None = None) -> None:
        self.config = config
        self.root = Path(config.project["path"]).resolve()
        self.repo = GitRepository(self.root, config.project.get("remote", "origin"), config.project.get("git_timeout_seconds"), config.project.get("clean_before_sync", True))
        self.progress_callback = progress or (lambda **_: None)
        self.log_callback = log or (lambda **_: None)
        self.cancel_callback = cancel or (lambda: False)
        self.notification_attempted = notification_attempted or (lambda: None)
        self.step_total = 15
        self.step = 0
        self.step_name = ""
        self._verification_results: list[dict[str, Any]] = []

    def _ensure_running(self) -> None:
        if self.cancel_callback():
            raise RuntimeError("代码检查已终止")

    def _notify_result(self, result: CheckResult, threshold: str) -> None:
        self.notification_attempted()
        try:
            warnings = notify(result.findings, threshold, self.config.checks.get("feishu_webhook"), self.config.checks.get("task_name"), result.status)
        except Exception as exc:
            logger.error("review.feishu.exception type=%s", type(exc).__name__)
            warnings = ["飞书通知发送失败：通知处理发生异常"]
        result.warnings.extend(warnings)
        if warnings:
            logger.warning("review.feishu.failed warnings=%s", len(warnings))

    def _step(self, message: str, **details: Any) -> None:
        self._ensure_running()
        self.step += 1
        self.step_name = message
        logger.info("step.begin name=%s details=%s", message, details)
        self.progress_callback(current=self.step, total=self.step_total, step_name=self.step_name, message=message, **details)
        self.log_callback(kind="pipeline", message=message, **details)

    def _done(self, message: str, **details: Any) -> None:
        details.setdefault("result", "成功")
        logger.info("step.end name=%s details=%s", message, details)
        self.progress_callback(current=self.step, total=self.step_total, step_name=self.step_name, message=f"{message}执行完毕", **details)
        self.log_callback(kind="pipeline", message=f"{message}执行完毕", **details)


    def plan_tool_coverage(self, rules: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], str]:
        """Match Skill clauses to deterministic checkers without calling the model."""
        return classify_skill_rules(rules), "local-keywords"
    def load_previous_sha(self, state_path: Path) -> str | None:
        state = json.loads(state_path.read_text(encoding="utf-8")) if state_path.is_file() else {}
        return state.get("last_successful_sha")

    def save_successful_check(self, state_path: Path, current: str, checked_at: str) -> dict[str, str]:
        """Persist the successful snapshot together with its commit log."""
        info = self.repo.commit_summary(current)
        state_path.parent.mkdir(parents=True, exist_ok=True)
        state_path.write_text(json.dumps({
            "last_successful_sha": info.get("sha") or current,
            "last_successful_commit_message": info.get("subject") or "",
            "last_successful_commit_author": info.get("author") or "",
            "last_successful_commit_time": info.get("date") or "",
            "checked_at": checked_at,
        }, ensure_ascii=False, indent=2), encoding="utf-8")
        return info

    def collect_diff(self, old: str, current: str) -> tuple[list[str], str]:
        files = self.repo.changed_files(old, current)
        diff = self.repo.diff(old, current) or ""
        if files and not diff.strip():
            raise RuntimeError("Git 检测到变更文件，但未读取到具体 Diff，已停止模型检查")
        return files, diff

    @staticmethod
    def is_review_script(path: str) -> bool:
        """Only review C# scripts under Game/Assets."""
        normalized = path.replace("\\", "/").lstrip("./")
        return normalized.lower().endswith(".cs") and normalized.lower().startswith("game/assets/")

    @staticmethod
    def filter_review_files(files: list[str], diff: str) -> tuple[list[str], list[str], str]:
        """Keep only Game/Assets C# changes for text validation and model review."""
        cs_files = [path for path in files if ReviewPipeline.is_review_script(path)]
        skipped = [path for path in files if not ReviewPipeline.is_review_script(path)]
        parts: list[str] = []
        for part in re.split(r"(?=^diff --git )", diff, flags=re.MULTILINE):
            if not part.strip():
                continue
            match = re.search(r"^diff --git a/(.+?) b/(.+)$", part, re.MULTILINE)
            if match and ReviewPipeline.is_review_script(match.group(2)):
                parts.append(part)
        return cs_files, skipped, "".join(parts)

    @staticmethod
    def changed_lines(diff: str) -> dict[str, set[int]]:
        """Map each changed file to added lines in the current snapshot."""
        changed: dict[str, set[int]] = {}
        path = None
        line = None
        for text in diff.splitlines():
            if text.startswith("diff --git "):
                match = re.match(r"^diff --git a/(.+?) b/(.+)$", text)
                path = match.group(2) if match else None
                line = None
            elif text.startswith("@@ "):
                match = re.match(r"^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@", text)
                line = int(match.group(1)) if match else None
            elif line is not None and path is not None:
                if text.startswith("+"):
                    changed.setdefault(path, set()).add(line)
                    line += 1
                elif text.startswith(" "):
                    line += 1
        return changed

    @staticmethod
    def is_changed_finding(finding: Finding, changed: dict[str, set[int]]) -> bool:
        path = str(finding.file or "").replace("\\", "/")
        while path.startswith("./"):
            path = path[2:]
        return isinstance(finding.line, int) and not isinstance(finding.line, bool) and finding.line in changed.get(path, set())

    @staticmethod
    def filter_model_scope(files: list[str], diff: str, rules: list[dict[str, Any]]) -> tuple[list[str], str]:
        terms = set()
        for rule in rules:
            terms.update(word.lower() for word in re.findall(r"[A-Za-z_][A-Za-z0-9_]{5,}", str(rule.get("content") or "")))
        if not terms:
            return files, diff
        sections = re.split(r"(?=^diff --git )", diff, flags=re.MULTILINE)
        selected, selected_files = [], []
        for section in sections:
            if not section.strip():
                continue
            match = re.search(r"^diff --git a/(.*?) b/(.*?)$", section, re.MULTILINE)
            path = match.group(2) if match else ""
            if any(term in section.lower() for term in terms):
                selected.append(section)
                if path and path not in selected_files:
                    selected_files.append(path)
        return (selected_files, "".join(selected)) if selected else (files, diff)

    def validate_changed_files(self, files: list[str]) -> list[str]:
        errors = []
        for rel in files:
            if not self.is_review_script(rel):
                continue
            path = self.root / rel
            if path.is_file():
                try: path.read_text(encoding="utf-8", errors="strict")
                except UnicodeError as exc: errors.append(f"{rel}: 编码错误 {exc}")
        return errors

    def split_diff(self, diff: str, files: list[str], chunk_size: int = 32000) -> list[dict[str, Any]]:
        if chunk_size <= 0:
            raise ValueError("chunk_size 必须大于 0")
        pieces = []
        for file_part in re.split(r"(?=^diff --git )", diff, flags=re.MULTILINE):
            if not file_part.strip():
                continue
            match = re.search(r"^diff --git a/(.+?) b/(.+)$", file_part, re.MULTILINE)
            file_name = match.group(2) if match else ""
            if file_name and not self.is_review_script(file_name):
                continue
            if not file_name:
                continue
            for i in range(0, len(file_part), chunk_size):
                pieces.append({"file": file_name, "diff": file_part[i:i + chunk_size],
                               "part": i // chunk_size + 1})
        # First-fit decreasing: a large middle file cannot separate small ones.
        chunks = []
        for piece in sorted(pieces, key=lambda item: -len(item["diff"])):
            for batch in chunks:
                paths = set(batch["files"]) | {piece["file"]}
                if len(paths) <= 8 and len(batch["diff"]) + len(piece["diff"]) <= chunk_size:
                    break
            else:
                batch = {"files": [], "diff": "", "segments": []}
                chunks.append(batch)
            if piece["file"] not in batch["files"]:
                batch["files"].append(piece["file"])
            batch["segments"].append(piece)
            batch["diff"] += piece["diff"]
        return chunks

    @staticmethod
    def parse_model_json(content: str) -> dict[str, Any]:
        text = content.strip()
        fenced = re.search(r"```(?:json)?\s*(.*?)```", text, re.DOTALL)
        if fenced:
            text = fenced.group(1).strip()
        start = text.find("{")
        if start >= 0:
            # Codex JSONL can contain a valid object followed by diagnostics
            # or another event. Decode exactly one object instead of using
            # rfind("}"), which makes json.loads reject trailing content.
            try:
                parsed, _ = json.JSONDecoder().raw_decode(text[start:])
            except json.JSONDecodeError:
                parsed = json.loads(text)
        else:
            parsed = json.loads(text)
        if not isinstance(parsed, dict):
            raise json.JSONDecodeError("model response is not an object", text, 0)
        findings = parsed.get("findings", [])
        if not isinstance(findings, list) or any(not isinstance(item, dict) for item in findings):
            raise ValueError("模型返回的 findings 必须是对象数组")
        if any(not str(item.get("message") or "").strip() for item in findings):
            raise ValueError("模型返回的问题 message 为空")
        allowed_severity = {"critical", "high", "medium", "low"}
        for item in findings:
            severity = str(item.get("severity") or "medium").lower()
            if severity not in allowed_severity:
                raise ValueError(f"模型返回的问题 severity 无效: {severity}")
            if item.get("file") is not None and not isinstance(item.get("file"), str):
                raise ValueError("模型返回的问题 file 必须是字符串或 null")
            if item.get("line") is not None and (isinstance(item.get("line"), bool) or not isinstance(item.get("line"), int) or item.get("line") < 1):
                raise ValueError("模型返回的问题 line 必须是正整数或 null")
            if item.get("confidence") is not None:
                confidence = item.get("confidence")
                if isinstance(confidence, bool) or not isinstance(confidence, (int, float)) or not 0 <= confidence <= 1:
                    raise ValueError("模型返回的问题 confidence 必须在 0 到 1 之间")
        for key in ("open_questions", "test_gaps"):
            if key in parsed and not isinstance(parsed[key], list):
                raise ValueError(f"模型返回的 {key} 必须是数组")
        return parsed

    @staticmethod
    def format_review_prompt(chunk: dict[str, Any], rules: list[dict[str, Any]], file_context: str = "", allow_extra_rules: bool = False) -> str:
        # Use a fence longer than any fence in the source so code stays intact.
        def fenced(text: str, language: str = "") -> str:
            fence = "`" * max(3, max((len(m.group()) + 1 for m in re.finditer(r"`+", text)), default=3))
            return f"{fence}{language}\n{text}\n{fence}"

        instruction = "请依据以下 Skill 审查变更。" if not allow_extra_rules else "请依据以下 Skill 审查变更，也可以报告 Skill 未覆盖但有代码依据的问题。"
        if not allow_extra_rules:
            instruction += "每条 finding 的 rule 必须引用 Skill 原文中的条款，不能为 null，也不能输出 Skill 以外的分析。"
        instruction += "请逐文件独立检查，不要遗漏批次内的文件。每条 finding 必须对应实际文件和行号，不得混淆文件归属；上下文不足时写入 open_questions。片段编号仅表示同一文件的分段，不是源码行号。"
        diff_sections = "\n\n".join(
            f"### 文件：{segment['file']}（片段 {segment['part']}）\n"
            + fenced(segment["diff"], "diff")
            for segment in chunk.get("segments", [])
        ) or fenced(chunk["diff"], "diff")
        sections = ["# 代码变更检查", instruction, MODEL_OUTPUT_CONTRACT,
                    "## 变更文件", "\n".join(f"- {path}" for path in chunk["files"]),
                    "## 检查快照", f"快照 SHA：{chunk.get('metadata', {}).get('commit_sha') or '未知'}\n此 SHA 仅表示检查版本，不表示问题归属。请使用当前快照中的文件路径和行号定位问题，归属由 Git blame 解析。",
                    "## 代码差异", "保留 Git diff 行号区间；+ 为新增，- 为删除，空格为上下文。", diff_sections,
                    # Git diff already contains the changed code. Keep the
                    # optional file context only for chunks without a diff,
                    # so unchanged source is not sent twice.
                    "## 补充文件上下文", file_context if not chunk.get("diff", "").strip() else "Diff 已包含变更代码，无需重复附加完整文件上下文。", "## 检查 Skill"]
        for rule in rules:
            sections.extend([f"### {rule.get('path', 'Skill')}", fenced(rule.get("content", ""), "markdown")])
        return "\n\n".join(sections)

    @staticmethod
    def format_codex_prompt(old_sha: str, current_sha: str, files: list[str], rules: list[dict[str, Any]], allow_extra_rules: bool, batch_diff: str = "") -> str:
        scope = "可以补充 Skill 以外但有代码依据的问题。" if allow_extra_rules else "只报告 Skill 原文覆盖的问题。"
        skills = "\n\n".join(f"### {item.get('path', 'Skill')}\n{item.get('content', '')}" for item in rules)
        return ("你正在服务器工程目录中执行一次增量代码审查。请自行使用 git 查看并理解变更，不要修改任何文件，不要执行破坏性命令。\n"
                f"审查范围：{old_sha}..{current_sha}\n本批必须逐个审查的变更文件：{json.dumps(files, ensure_ascii=False)}\n"
                "请逐个审查本批文件的全部变更行，可以读取关联文件和调用方作为上下文，只报告本批文件的新增或修改行。"
                "输出 JSON 须额外包含 reviewed_files 字符串数组，逐项列出本批已完成审查的文件；未完成审查不得列入。"
                "请读取相关源码、调用方、生命周期和工程内 AGENTS.md/SKILL.md，必要时扩大搜索范围。" + scope + "\n"
                + MODEL_OUTPUT_CONTRACT + "\n检查规则：\n" + skills
                + "\n本批 Git diff（JSON 字符串，保留换行转义）：\n" + json.dumps(batch_diff, ensure_ascii=False))

    @staticmethod
    def codex_batches(files: list[str], batch_size: int) -> list[list[str]]:
        if batch_size < 1 or batch_size > 50:
            raise ValueError("codex_batch_files 必须在 1 到 50 之间")
        ordered = sorted(set(files), key=lambda path: (str(Path(path).parent).casefold(), path.casefold()))
        return [ordered[i:i + batch_size] for i in range(0, len(ordered), batch_size)]

    @staticmethod
    def format_verification_prompt(old_sha: str, current_sha: str, findings: list[Finding]) -> str:
        candidates = [{"id": index, **finding.as_dict()} for index, finding in enumerate(findings)]
        return (
            "你正在服务器工程目录中独立复核另一轮代码审查产生的候选问题。"
            "这是一次全新的核验，不得假设或沿用此前审查会话的分析。不要修改任何文件，不要执行破坏性命令。\n"
            f"变更范围：{old_sha}..{current_sha}\n"
            "请对每个候选问题读取当前快照源码、Git diff、调用方、生命周期和相关配置，判断所述问题是否真实存在，"
            "并确认问题行属于该变更范围的新增或修改行。证据不足、仅有可能性、依赖未验证假设时必须判定为 false。\n"
            "只输出一个 JSON 对象，不要输出 Markdown、解释或代码块。结构必须是 "
            '{"verifications":[{"id":0,"confirmed":true,"reason":"基于具体代码的简短证据"}]}。'
            "必须逐项返回全部 id，不能新增、遗漏或重复；confirmed 必须是布尔值，reason 不能为空。\n"
            "候选问题（JSON）：\n" + json.dumps(candidates, ensure_ascii=False)
        )

    @staticmethod
    def parse_verifications(content: str, expected_count: int) -> list[dict[str, Any]]:
        text = content.strip()
        fenced = re.search(r"```(?:json)?\s*(.*?)```", text, re.DOTALL)
        if fenced:
            text = fenced.group(1).strip()
        start = text.find("{")
        if start < 0:
            raise ValueError("Codex 反查结果不是 JSON 对象")
        parsed, _ = json.JSONDecoder().raw_decode(text[start:])
        if not isinstance(parsed, dict):
            raise ValueError("Codex 反查结果不是 JSON 对象")
        items = parsed.get("verifications")
        if not isinstance(items, list) or len(items) != expected_count:
            raise ValueError("Codex 反查结果数量与候选问题不一致")
        expected_ids = set(range(expected_count))
        actual_ids = {item.get("id") for item in items if isinstance(item, dict)}
        if actual_ids != expected_ids or len(actual_ids) != len(items):
            raise ValueError("Codex 反查结果存在遗漏、重复或无效 id")
        for item in items:
            if not isinstance(item.get("confirmed"), bool):
                raise ValueError("Codex 反查结果 confirmed 必须是布尔值")
            if not str(item.get("reason") or "").strip():
                raise ValueError("Codex 反查结果 reason 不能为空")
        return sorted(items, key=lambda item: item["id"])

    def verify_findings(self, findings: list[Finding], old_sha: str, current_sha: str,
                        report_dir: Path, runner: CodexRunner) -> tuple[list[Finding], bool]:
        """Recheck candidates in fresh Codex exec calls before reporting them."""
        if not findings:
            return [], False
        batch_size = int(self.config.model_service.get("codex_verification_batch_findings", 10))
        if batch_size < 1 or batch_size > 50:
            raise ValueError("codex_verification_batch_findings 必须在 1 到 50 之间")
        confirmed: list[Finding] = []
        verification_failed = False
        for batch_index, start in enumerate(range(0, len(findings), batch_size), 1):
            self._ensure_running()
            batch = findings[start:start + batch_size]
            prompt = self.format_verification_prompt(old_sha, current_sha, batch)
            input_path = report_dir / f"codex-verification-input-{batch_index:03d}.md"
            output_path = report_dir / f"codex-verification-output-{batch_index:03d}.txt"
            input_path.write_text(prompt, encoding="utf-8")
            try:
                # CodexRunner never supplies a session_id, so every verification
                # uses a new `codex exec` and cannot inherit review history.
                content = runner.run(prompt, self.cancel_callback)
                output_path.write_text(content, encoding="utf-8")
                decisions = self.parse_verifications(content, len(batch))
                kept = []
                for decision, finding in zip(decisions, batch):
                    if decision["confirmed"]:
                        confirmed.append(finding)
                        kept.append(decision["id"])
                # Store the complete decision evidence without adding it to the
                # Feishu-facing finding text.
                self._verification_results.append({"name": "codex-verification", "batch": batch_index, "status": "passed", "candidates": len(batch), "confirmed": len(kept), "decisions": decisions})
            except (CodexRunnerError, json.JSONDecodeError, OSError, ValueError) as exc:
                if self.cancel_callback():
                    raise RuntimeError("代码检查已终止") from exc
                verification_failed = True
                self._verification_results.append({"name": "codex-verification", "batch": batch_index, "status": "failed", "candidates": len(batch), "error": str(exc)})
                logger.warning("review.codex.verification_failed batch=%s error_type=%s", batch_index, type(exc).__name__)
        return confirmed, verification_failed

    @staticmethod
    def finding_matches_skill(item: dict[str, Any], rules: list[dict[str, Any]]) -> bool:
        rule = str(item.get("rule") or "").strip()
        if len(rule) < 4:
            return False
        return any(rule in str(source.get("content") or "") for source in rules)

    def build_file_context(self, files: list[str], diff: str = "", limit: int = 24000) -> tuple[str, int]:
        """Build structural and local context without repeating the full file."""
        sections=[]; count=0
        for rel in files:
            if not self.is_review_script(rel): continue
            path=self.root/rel
            if not path.is_file(): continue
            lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
            # Keep only imports, namespace/type declarations and attributes.
            # The diff already carries the changed body, especially for new files.
            header = []
            for i, line in enumerate(lines[:120]):
                if (re.match(r"\s*(?:(?:public|internal|private|protected|abstract|sealed|static|partial|readonly|unsafe|new)\s+)*(?:using\b|namespace\b|class\b|struct\b|interface\b|enum\b|record\b|\[)", line)
                        or (header and line.strip() in {"{", "}"} and i < 40)):
                    header.append(f"{i + 1:>5}: {line}")
            ranges = []
            if diff:
                for match in re.finditer(r"^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@", diff, re.MULTILINE):
                    start = max(0, int(match.group(1)) - 1 - 30)
                    length = int(match.group(2) or 1)
                    ranges.append((start, min(len(lines), start + length + 60)))
            merged=[]
            for start, end in sorted(ranges):
                if merged and start <= merged[-1][1]: merged[-1] = (merged[-1][0], max(end, merged[-1][1]))
                else: merged.append((start, end))
            selected=[]
            for start, end in merged:
                selected.extend(f"{i + 1:>5}: {lines[i]}" for i in range(start, end))
            # A new file's diff already contains the entire body; don't duplicate it.
            is_new_file = bool(re.search(r"^new file mode\b", diff, re.MULTILINE))
            text = "\n".join(header if is_new_file else header + selected)
            if len(text)>limit: text=text[:limit]+"\n# ... 上下文过大，已截断"
            sections.append(f"### {rel}（变更附近上下文）\n```csharp\n{text}\n```"); count+=1
        return "\n\n".join(sections), count
    def run(self) -> CheckResult:
        # 保留跨运行日志；RotatingFileHandler 负责按大小轮转。
        self.step = 0
        started = time.perf_counter()
        logger.info("review.begin project=%s branch=%s", self.config.project.get("name"), self.config.project.get("branch"))
        executed_at = datetime.now().isoformat(timespec="seconds")
        branch = str(self.config.project.get("branch", "unknown"))
        safe_project = re.sub(r"[^A-Za-z0-9._-]+", "-", self.root.name) or "project"
        safe_branch = re.sub(r"[^A-Za-z0-9._-]+", "-", branch) or "branch"
        configured_root = os.environ.get("WORKBENCH_CODE_REVIEW_DATA_DIR")
        if configured_root:
            storage_base = Path(configured_root).expanduser()
        else:
            user_root = Path(os.environ.get("LOCALAPPDATA") or os.environ.get("XDG_DATA_HOME") or Path.home() / ".local" / "share") / "LocalWorkbench"
            storage_base = user_root / "output" / "code-review"
        storage_root = storage_base / f"{safe_project}-{safe_branch}"
        storage_root.mkdir(parents=True, exist_ok=True)
        state_path = storage_root / "state.json"
        sequence_path = storage_root / "execution-sequence.json"
        try:
            sequence = json.loads(sequence_path.read_text(encoding="utf-8")) if sequence_path.is_file() else {}
        except (OSError, json.JSONDecodeError):
            sequence = {}
        sequence_number = int(sequence.get("next", 1))
        execution_id = f"{safe_project}-{safe_branch}-{sequence_number:04d}"
        sequence_path.parent.mkdir(parents=True, exist_ok=True)
        sequence_path.write_text(json.dumps({"next": sequence_number + 1}, indent=2), encoding="utf-8")
        self._step("同步 Git 分支")
        current, operations = self.repo.sync_with_trace(self.config.project["branch"])
        self._done("同步 Git 分支", operations=operations, current_sha=current)
        old = self.load_previous_sha(state_path)
        if not old:
            # 首次执行从昨天凌晨 00:00 前的最后一次提交开始。
            yesterday_midnight = (datetime.now() - timedelta(days=1)).replace(hour=0, minute=0, second=0, microsecond=0)
            old = self.repo.initial_sha(before=yesterday_midnight)
        old_info = self.repo.commit_summary(old) if old else {"sha": None}
        self._step("读取上次检查 SHA", **old_info)
        self._done("读取上次检查 SHA", **old_info)
        if old == current:
            logger.info("review.skipped sha=%s reason=no-new-commit", current)
            result = CheckResult("skipped", old, current, execution_id=execution_id, executed_at=executed_at, elapsed_seconds=round(time.perf_counter() - started, 3), project_path=str(self.root), branch=branch)
            result.warnings.append("没有新的提交，本次无需重复检查")
            report = storage_root / "reports" / execution_id / "result.json"
            report.parent.mkdir(parents=True, exist_ok=True)
            result.report_path = str(report)
            report.write_text(json.dumps(result.as_display_dict(), ensure_ascii=False, indent=2), encoding="utf-8")
            self._notify_result(result, str(self.config.checks.get("failure_threshold", "high")).lower())
            updated_report = report.with_name(f".{execution_id}.tmp")
            updated_report.write_text(json.dumps(result.as_display_dict(), ensure_ascii=False, indent=2), encoding="utf-8")
            updated_report.replace(report)
            return result
        self._step("读取 Diff 内容")
        files, diff = self.collect_diff(old, current)
        diff_path = storage_root / "reports" / execution_id / "changes.diff"
        diff_path.parent.mkdir(parents=True, exist_ok=True)
        diff_path.write_text(diff, encoding="utf-8")
        self._done("读取 Diff 内容", files=len(files), diff_chars=len(diff), diff_path=str(diff_path))
        self._step("过滤非 C# 文件", files=len(files))
        files, skipped_files, diff = self.filter_review_files(files, diff)
        changed_lines = self.changed_lines(diff)
        self._done("过滤非 C# 文件", kept=len(files), skipped=len(skipped_files), skipped_files=skipped_files)
        self._step("检查变更文件", files=len(files))
        validation_errors = self.validate_changed_files(files)
        self._done("检查变更文件", errors=validation_errors, files=len(files))
        result = CheckResult("failed", old, current, files, execution_id=execution_id, executed_at=executed_at, project_path=str(self.root), branch=branch)
        result.warnings.extend(validation_errors)
        self._step("检查 Runtime 代码中的 Editor 引用")
        # This built-in boundary check is always enabled; the toggle only scopes
        # model findings outside the configured Skill rules.
        result.findings.extend(f for f in (Finding(**x) for x in unity_runtime_findings(self.root, files, self.config.checks.get("editor_markers", ["UnityEditor", "/Editor/", "\\Editor\\"]))) if self.is_changed_finding(f, changed_lines))
        self._done("检查 Runtime 代码中的 Editor 引用", findings=len(result.findings))
        self._step("执行本地检查器", files=len(files))
        local_findings = [x for x in run_local_checkers(self.root, files) if self.is_changed_finding(Finding(**x), changed_lines)]
        result.findings.extend(Finding(**x) for x in local_findings)
        result.tool_results.append({"name": "local-checkers", "status": "passed", "findings": local_findings, "count": len(local_findings)})
        self._done("执行本地检查器", findings=len(local_findings), tools=["unity-api-misuse", "hot-path-performance", "comment-hygiene", "naming-conventions"])
        self._step("读取代码检查 Skill")
        skill_paths=self.config.checks.get("skill_paths") or []; rules = load_matching(self.root, files, skill_paths); missing=[item for item in skill_paths if not Path(item).expanduser().exists()]
        self._done("读取代码检查 Skill", skills=len(rules), paths=[rule["path"] for rule in rules], missing=missing)
        self._step("生成工具匹配计划")
        coverage, plan_source = self.plan_tool_coverage(rules)
        self._done("生成工具匹配计划", source=plan_source, rules=len(coverage))
        self._step("匹配本地检查器")
        local_rules = [item for item in coverage if item["mode"] in {"local_tool", "local_and_model"}]
        model_rules = model_skill_rules(rules, coverage)
        self._done("匹配本地检查器", coverage=coverage, local_rules=len(local_rules), model_rules=len(model_rules))
        result.tool_results.append({"name": "skill-coverage", "rules": coverage})
        if not rules and skill_paths:
            result.warnings.append("已配置 Skill 路径，但没有读取到 SKILL.md")
            result.agent_status = "unavailable"; result.status = "error"
        self._step("执行编译检查")
        compile_result = run_compile(self.root, self.config.checks.get("compile_command"))
        if compile_result: result.tool_results.append(compile_result)
        self._done("执行编译检查", result=compile_result or "未配置编译命令")
        configured_backend = self.config.model_service.get("backend")
        # Legacy/custom configs that only provide api_url continue to use HTTP;
        # the shipped config explicitly selects the server-local Codex backend.
        backend = str(configured_backend or ("http" if self.config.model_service.get("api_url") else "codex")).lower()
        self._step("执行代码审查", backend=backend, files=len(files))
        try:
            findings = []
            failed_chunks = []
            allow_extra_rules = bool(self.config.checks.get("allow_extra_rules"))
            chunks = []
            if backend == "codex":
                model = str(self.config.model_service.get("model") or "").strip() or None
                batch_size = int(self.config.model_service.get("codex_batch_files", 4))
                batches = self.codex_batches(files, batch_size)
                runner = CodexRunner(self.root, self.config.model_service.get("timeout_seconds", 900), self.config.model_service.get("executable"), model, self.config.model_service.get("sandbox", "read-only"))
                diff_by_file = {}
                for section in re.split(r"(?=^diff --git )", diff, flags=re.MULTILINE):
                    match = re.match(r"^diff --git a/(.+?) b/(.+)$", section, re.MULTILINE)
                    if match:
                        diff_by_file[match.group(2)] = section
                manifest = {"execution_id": execution_id, "old_sha": old, "current_sha": current, "backend": "codex", "model": model, "batch_size": batch_size, "concurrency": 1, "rules": [{"path": rule.get("path"), "clause": rule.get("clause"), "sha256": hashlib.sha256(str(rule.get("content") or "").encode("utf-8")).hexdigest()} for rule in model_rules], "batches": []}
                manifest_path = diff_path.parent / "review-manifest.json"
                manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
                for index, batch in enumerate(batches, 1):
                    self._ensure_running()
                    prompt = self.format_codex_prompt(old, current, batch, model_rules, allow_extra_rules, "".join(diff_by_file.get(path, "") for path in batch))
                    prompt_path = diff_path.parent / f"codex-input-{index:03d}.md"
                    output_path = diff_path.parent / f"codex-output-{index:03d}.txt"
                    prompt_path.write_text(prompt, encoding="utf-8")
                    record = {"batch": index, "files": batch, "input": prompt_path.name, "input_sha256": hashlib.sha256(prompt.encode("utf-8")).hexdigest(), "output": output_path.name, "status": "running"}
                    manifest["batches"].append(record)
                    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
                    self.progress_callback(current=self.step, total=self.step_total, step_name=self.step_name, message="执行 Codex 审查批次", batch=index, batches=len(batches), files=batch)
                    fatal_model_error = False
                    try:
                        content = runner.run(prompt, self.cancel_callback)
                        output_path.write_text(content, encoding="utf-8")
                        parsed = self.parse_model_json(content)
                        reviewed = parsed.get("reviewed_files")
                        if not isinstance(reviewed, list) or any(not isinstance(item, str) for item in reviewed) or set(batch) - set(reviewed):
                            raise ValueError("模型未确认审查本批全部文件")
                        batch_findings = parsed.get("findings", [])
                        for item in batch_findings:
                            if item.get("file") not in batch:
                                raise ValueError("模型返回的问题不属于本批文件")
                        findings.extend(batch_findings)
                        record["status"] = "passed"
                        result.tool_results.append({"name": "codex-review", "batch": index, "status": "passed", "files": batch, "open_questions": parsed.get("open_questions", []), "test_gaps": parsed.get("test_gaps", [])})
                    except (CodexRunnerError, json.JSONDecodeError, OSError, ValueError) as exc:
                        if self.cancel_callback():
                            raise RuntimeError("代码检查已终止") from exc
                        record["status"] = "failed"
                        record["error"] = str(exc)
                        failed = {"chunk": index, "files": batch, "error": str(exc)}
                        failed_chunks.append(failed)
                        result.tool_results.append({"name": "codex-review", "status": "failed", **failed})
                        result.warnings.append(f"Codex 审查批次 {index}/{len(batches)} 失败：{exc}")
                        logger.warning("review.codex.batch_failed batch=%s error_type=%s", index, type(exc).__name__)
                        if isinstance(exc, CodexRunnerError) and ("model_not_found" in str(exc) or "model_not_in_accessible_catalog" in str(exc)):
                            fatal_model_error = True
                    finally:
                        manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
                    if fatal_model_error:
                        for remaining_index, remaining in enumerate(batches[index:], index + 1):
                            reason = "模型不可用，批次未执行"
                            manifest["batches"].append({"batch": remaining_index, "files": remaining, "status": "not_started", "error": reason})
                            failed = {"chunk": remaining_index, "files": remaining, "error": reason}
                            failed_chunks.append(failed)
                            result.tool_results.append({"name": "codex-review", "status": "failed", **failed})
                        result.warnings.append("Codex 模型不可用，已停止剩余批次；检查进度未更新")
                        manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
                        break
            else:
                model_files, model_diff = self.filter_model_scope(files, diff, model_rules)
                chunks = self.split_diff(model_diff, model_files) if model_rules else []
                client = LocalModelClient(self.config.model_service.get("api_url", "http://10.0.27.224:8317/v1"), self.config.model_service.get("model", "gpt-5.6-sol"), self.config.model_service.get("timeout_seconds", 300), self.config.model_service.get("max_output_tokens", 2000), self.config.model_service.get("api_key"))
            for index, chunk in enumerate(chunks, 1):
                chunk["metadata"] = {"commit_sha": current}
                file_context = ""
                prompt = self.format_review_prompt(chunk, model_rules, file_context, allow_extra_rules)
                prompt_path = diff_path.parent / f"model-input-{index:03d}.md"
                prompt_path.write_text(prompt, encoding="utf-8")
                self.progress_callback(current=self.step, total=self.step_total, step_name=self.step_name, message="发送模型检查代码切片", chunk=index, chunks=len(chunks), diff_chars=len(chunk["diff"]), prompt_path=str(prompt_path))
                scope = "可以补充 Skill 以外的代码问题。" if allow_extra_rules else "只报告 Skill 原文覆盖的问题。"
                messages = [{"role": "system", "content": "你是 Unity C# 代码审查器。" + scope + MODEL_OUTPUT_CONTRACT}, {"role": "user", "content": prompt}]
                parsed = None
                last_error = None
                max_attempts = 3
                for attempt in range(1, max_attempts + 1):
                    self._ensure_running()
                    try:
                        content = client.complete(messages)
                        (diff_path.parent / f"model-output-{index:03d}-attempt-{attempt:02d}.txt").write_text(content, encoding="utf-8")
                        parsed = self.parse_model_json(content)
                        if attempt > 1:
                            self.log_callback(kind="pipeline", message="模型切片重试成功", chunk=index, attempt=attempt)
                        break
                    except (ModelServiceError, json.JSONDecodeError, OSError, ValueError) as exc:
                        last_error = exc
                        logger.warning("model.chunk_failed chunk=%s attempt=%s/%s error=%s", index, attempt, max_attempts, exc)
                        self.log_callback(kind="pipeline", message="模型切片请求失败", chunk=index, attempt=attempt, max_attempts=max_attempts, error=str(exc))
                        if attempt < max_attempts:
                            self.progress_callback(current=self.step, total=self.step_total, step_name=self.step_name, message="模型请求重试", chunk=index, chunks=len(chunks), attempt=attempt + 1, max_attempts=max_attempts)
                if parsed is None:
                    # A single slow/unavailable request must not abort the whole
                    # review. Keep the failure explicit so the report can be
                    # retried later without pretending that this chunk passed.
                    failed_chunks.append({"chunk": index, "error": str(last_error), "attempts": max_attempts, "files": chunk.get("files", [])})
                    result.tool_results.append({"name": "model-review", "chunk": index, "status": "failed", "error": str(last_error), "attempts": max_attempts, "files": chunk.get("files", [])})
                    result.warnings.append(f"模型切片 {index}/{len(chunks)} 重试 {max_attempts} 次后失败：{last_error}")
                    continue
                chunk_findings = parsed.get("findings", [])
                if not allow_extra_rules:
                    chunk_findings = [item for item in chunk_findings if self.finding_matches_skill(item, model_rules)]
                findings.extend(chunk_findings); result.tool_results.append({"name":"model-review","chunk":index,"open_questions":parsed.get("open_questions",[]),"test_gaps":parsed.get("test_gaps",[])})
            self._done("执行代码审查", backend=backend, chunks=len(batches) if backend == "codex" else len(chunks), findings=len(findings), failed_chunks=failed_chunks)
            if rules:
                result.agent_status = "partial" if failed_chunks else "passed"
            if failed_chunks:
                result.status = "error"
            for item in findings:
                finding = Finding("agent", item.get("severity", "medium"), item.get("message", ""), item.get("file"), item.get("line"), item.get("rule"), item.get("suggestion"), item.get("confidence"))
                if self.is_changed_finding(finding, changed_lines):
                    result.findings.append(finding)
        except (ModelServiceError, CodexRunnerError, json.JSONDecodeError, OSError, ValueError) as exc:
            result.agent_status = "unavailable"
            result.warnings.append(f"模型服务不可用或返回格式无效: {exc}")
            result.status = "error"
        # Reuse attribution when multiple rules report the same source line.
        if result.findings:
            candidate_count = len(result.findings)
            self._step("反查候选问题", candidates=candidate_count)
            verification_runner = CodexRunner(
                self.root,
                self.config.model_service.get("timeout_seconds", 900),
                self.config.model_service.get("executable"),
                str(self.config.model_service.get("model") or "").strip() or None,
                self.config.model_service.get("sandbox", "read-only"),
            )
            verified, verification_failed = self.verify_findings(
                result.findings, old, current, diff_path.parent, verification_runner
            )
            result.findings = verified
            result.tool_results.extend(self._verification_results)
            if verification_failed:
                result.status = "error"
                result.agent_status = "partial"
                result.warnings.append("部分问题反查失败，未确认的问题未发送飞书")
            self._done("反查候选问题", candidates=candidate_count, confirmed=len(verified), failed=verification_failed)
        if self.config.checks.get("enrich_attribution", True):
            attributions = {}
            for finding in result.findings:
                key = (finding.file, finding.line)
                if key not in attributions:
                    attributions[key] = self.repo.blame_line(current, finding.file, finding.line)
                attribution = attributions[key]
                finding.author = attribution["author"] if attribution else None
                finding.commit_sha = attribution["sha"] if attribution else None
                finding.author_email = attribution.get("email") if attribution else None
                if not attribution:
                    result.warnings.append(f"无法确定问题行归属：{finding.file}:{finding.line}，修改人和提交 SHA 标记为未知")
        if compile_result and compile_result["status"] == "failed":
            result.status = "error"
            result.warnings.append("编译检查执行失败，检查进度未更新")
        threshold = str(self.config.checks.get("failure_threshold", "high")).lower()
        if result.status != "error":
            result.status = "passed"
        self._step("汇总并保存检查结果")
        report_dir = storage_root / "reports"; report_dir.mkdir(parents=True, exist_ok=True)
        report = diff_path.parent / "result.json"
        result.report_path = str(report)
        result.elapsed_seconds = round(time.perf_counter() - started, 3)
        report.write_text(json.dumps(result.as_display_dict(), ensure_ascii=False, indent=2), encoding="utf-8")
        self._notify_result(result, threshold)
        elapsed = round(time.perf_counter() - started, 3)
        result.elapsed_seconds = elapsed
        updated_report = report.with_name(f".{execution_id}.tmp")
        updated_report.write_text(json.dumps(result.as_display_dict(), ensure_ascii=False, indent=2), encoding="utf-8")
        updated_report.replace(report)
        current_info = self.repo.commit_summary(current)
        logger.info("review.summary sha=%s author=%s subject=%s status=%s findings=%d elapsed_seconds=%s", current_info.get("sha"), current_info.get("author"), current_info.get("subject"), result.status, len(result.findings), elapsed)
        summary = {
            "检查结果": result.as_display_dict()["检查结果"],
            "失败切片": result.as_display_dict()["失败切片"],
            "上次检查节点": old,
            "当前检查节点": current,
            "更新文件": files,
            "问题内容": [{"严重程度": f.severity, "问题描述": f.message, "文件": f.file, "行数": f.line, "修改人姓名": f.author, "提交SHA": f.commit_sha, "规则": f.rule, "建议": f.suggestion, "可信度": f.confidence} for f in result.findings],
            "警告": result.warnings,
            "导出报告": result.report_path,
            "执行时间": executed_at,
            "总耗时": format_elapsed_time(elapsed),
            "工程路径": str(self.root),
            "分支": branch,
        }
        self.log_callback(kind="result", message="检查结果", **summary)
        logger.info("review.end status=%s current_sha=%s findings=%d agent_status=%s", result.status, current, len(result.findings), result.agent_status)
        if result.status == "passed": self.save_successful_check(state_path, current, datetime.now().isoformat(timespec="seconds"))
        return result
