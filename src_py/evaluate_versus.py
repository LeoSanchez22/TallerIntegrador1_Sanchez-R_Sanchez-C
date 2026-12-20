import argparse
import json
import sys
from pathlib import Path

SRC_PY = Path(__file__).resolve().parent
if str(SRC_PY) not in sys.path:
    sys.path.insert(0, str(SRC_PY))

from ml_engine.versus_engine import DEFAULT_SAMPLE, evaluar_versus  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser(description="Benchmark ML clásico vs Deep Learning")
    parser.add_argument("sample", nargs="?", default=str(DEFAULT_SAMPLE))
    parser.add_argument("zona_legacy", nargs="?", default=None)
    parser.add_argument("--zona", dest="zona", default=None)
    parser.add_argument("--cliente-id", dest="cliente_id", default=None)
    args = parser.parse_args()

    try:
        sample = int(args.sample)
    except (TypeError, ValueError):
        sample = DEFAULT_SAMPLE

    zona = args.zona if args.zona is not None else args.zona_legacy
    cliente_id = None
    if args.cliente_id is not None and str(args.cliente_id).strip() != "":
        try:
            cliente_id = int(args.cliente_id)
        except (TypeError, ValueError):
            print(json.dumps({"error": "El identificador de cliente debe ser un entero."}, ensure_ascii=False))
            return 1

    try:
        resultado = evaluar_versus(sample, zona=zona, cliente_id=cliente_id)
    except Exception as exc:  # pragma: no cover - depende del entorno
        print(json.dumps({"error": str(exc)}, ensure_ascii=False))
        return 1

    print(json.dumps(resultado, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
