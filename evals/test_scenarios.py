from scenario import *
import pytest


@pytest.mark.parametrize("case", cases("dev"), ids=lambda c: c["caseId"])
def test_business(case):
    execute(case)
    invariant(state())
