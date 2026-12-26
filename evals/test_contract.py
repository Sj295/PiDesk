import json
from pathlib import Path
import jsonschema

ROOT = Path(__file__).resolve().parents[1]


def read(path):
    return json.loads((ROOT / path).read_text())


def validate(name, data):
    jsonschema.validate(data, read("contracts/schemas/" + name + ".json"))


def score_c03(ids, stocks, lines, count):
    target = read("evals/cases/dev/C03.json")["expect"]
    assert (
        len(ids) == 21
        and count == target["ticketCount"]
        and len(set(ids)) == target["distinctTicketIds"]
    )
    assert stocks == target["heldDelta"] and lines == target["lineActiveDelta"]


def test_mock():
    f = read("contracts/examples/exchange.json")
    for name in ["proposal", "invalidated", "receipt"]:
        validate(name, f[name])
    assert (
        f["revised"]["targetSku"]
        == read("evals/cases/dev/C02.json")["expect"]["targetSku"]
    )
    score_c03([f["receipt"]["ticketId"]] * 21, {"N-L": 1}, {"L1": 1}, 1)
