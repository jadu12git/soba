# Compatibility shim: lets very old pip versions (before 21.3) do `pip install -e .`.
# All real configuration lives in pyproject.toml.
from setuptools import setup

setup()
