#!/bin/sh
# Creates the Python environment the arena agents' run_python tool uses (sandboxed; see workspace.js).
# Override the location with ARENA_PYTHON_ENV. Needs uv (brew install uv).
set -e
ENV_DIR="${ARENA_PYTHON_ENV:-$HOME/.local/share/football-arena/pyenv}"
mkdir -p "$(dirname "$ENV_DIR")"
uv venv --python 3.12 "$ENV_DIR"
VIRTUAL_ENV="$ENV_DIR" uv pip install pandas numpy scipy matplotlib scikit-learn statsmodels
"$ENV_DIR/bin/python" -c "import pandas, numpy, scipy, matplotlib, sklearn, statsmodels; print('analysis Python ready:', pandas.__version__)"
