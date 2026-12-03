"""Run the shared Local Agent implementation from the server tool entry point."""
import importlib
import importlib.util
import sys
from pathlib import Path


def main():
    package = Path(__file__).resolve().parents[2] / "machine-dashboard-client" / "src"
    name = "workbench_server_local_agent"
    spec = importlib.util.spec_from_file_location(name, package / "__init__.py")
    sys.modules[name] = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(sys.modules[name])
    importlib.import_module(f"{name}.local_agent").main()


if __name__ == "__main__":
    main()
