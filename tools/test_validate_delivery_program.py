#!/usr/bin/env python3
"""Guard program-continuation semantics against accidental weakening."""
from copy import deepcopy
import unittest

import yaml
import validate_delivery_program as delivery


class DeliveryProgramSemanticsTests(unittest.TestCase):
    def setUp(self):
        manifest = yaml.safe_load(delivery.MANIFEST_PATH.read_text(encoding="utf-8"))
        self.semantics = manifest["semantics"]

    def test_accepted_semantics(self):
        errors = []
        delivery.validate_program_semantics(self.semantics, errors)
        self.assertEqual(errors, [])

    def test_each_guard_is_required(self):
        for key in self.semantics["program_continuation"]:
            with self.subTest(guard=key):
                altered = deepcopy(self.semantics)
                altered["program_continuation"][key] = "disabled"
                errors = []
                delivery.validate_program_semantics(altered, errors)
                self.assertTrue(errors)

    def test_automatic_activation_is_still_forbidden(self):
        altered = deepcopy(self.semantics)
        altered["no_automatic_future_activation"] = False
        errors = []
        delivery.validate_program_semantics(altered, errors)
        self.assertTrue(errors)


if __name__ == "__main__":
    unittest.main()
