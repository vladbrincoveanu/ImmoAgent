#!/usr/bin/env python3
"""Runs every Python test through pytest, so conftest.py keeps them off real services."""
import os
import sys

import pytest

root = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
os.chdir(root)
sys.path.insert(0, root)
sys.exit(pytest.main(['-q', 'tests', 'Project/Tests', *sys.argv[1:]]))
