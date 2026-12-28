import unittest

from app.models import InfoItem


class ModelSerializationTests(unittest.TestCase):
    def test_broker_business_domain_serialization(self):
        item = InfoItem(title="wealth", business_domain="wealth", direction="client")
        self.assertEqual(item.to_dict()["business_domain"], "wealth")
        self.assertEqual(item.to_dict()["direction"], "client")


if __name__ == "__main__":
    unittest.main()
