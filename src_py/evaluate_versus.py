import json
import sys
from pathlib import Path

SRC_PY = Path(__file__).resolve().parent
if str(SRC_PY) not in sys.path:
    sys.path.insert(0, str(SRC_PY))

from ml_engine.versus_engine import DEFAULT_SAMPLE, evaluar_versus  # noqa: E402


def main() -> int:
    argumento = sys.argv[1] if len(sys.argv) > 1 else str(DEFAULT_SAMPLE)
    zona = sys.argv[2] if len(sys.argv) > 2 else None
    try:
        sample = int(argumento)
    except ValueError:
        sample = DEFAULT_SAMPLE

    try:
        resultado = evaluar_versus(sample, zona=zona)
    except Exception as exc:  # pragma: no cover - depende del entorno
        print(json.dumps({"error": str(exc)}, ensure_ascii=False))
        return 1

    print(json.dumps(resultado, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
