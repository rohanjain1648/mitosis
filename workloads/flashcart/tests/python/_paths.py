import os
import sys

_HERE = os.path.dirname(os.path.abspath(__file__))
_MODULES = os.path.normpath(os.path.join(_HERE, "..", "..", "modules"))
for _name in ("fraud", "recommend"):
    _p = os.path.join(_MODULES, _name)
    if _p not in sys.path:
        sys.path.insert(0, _p)
