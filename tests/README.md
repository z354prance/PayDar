# Tests

Browser tests run against a local server with throwaway data. They use only made-up data.

```sh
pip install playwright && playwright install chromium
DATA_DIR=/tmp/paydar-test PORT=8099 SETUP_CODE=TEST node server.js &
python3 tests/import_test.py tests/sample-neko.csv /tmp
```
