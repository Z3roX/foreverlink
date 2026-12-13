import base64
import importlib.util
import math
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
import zlib

import optional_cbor
import questdb
import snapshot

try:
    import cbor2 as native_cbor
except ImportError:
    native_cbor = None


def fallback_decoder():
    spec = importlib.util.spec_from_file_location('optional_cbor_without_cbor2', optional_cbor.__file__)
    module = importlib.util.module_from_spec(spec)
    with patch.dict(sys.modules, {'cbor2': None}):
        spec.loader.exec_module(module)
    return module.cbor2


class OptionalCborTests(unittest.TestCase):
    def setUp(self):
        self.fallback = fallback_decoder()

    def test_rfc8949_appendix_a_vectors(self):
        vectors = {
            '00': 0, '1818': 24, '1903e8': 1000, '1a000f4240': 1000000,
            '1bffffffffffffffff': 2**64 - 1, '20': -1, '3863': -100,
            '3903e7': -1000, '3bffffffffffffffff': -(2**64),
            'c249010000000000000000': 2**64, 'c349010000000000000000': -(2**64) - 1,
            'f90001': 2**-24, 'f93e00': 1.5, 'fa47c35000': 100000.0,
            'fb3ff199999999999a': 1.1, 'f97c00': math.inf, 'f9fc00': -math.inf,
            'f4': False, 'f5': True, 'f6': None, 'f7': None,
            '40': b'', '4401020304': b'\x01\x02\x03\x04', '60': '',
            '63e6b0b4': '水', '64f0908591': '𐅑',
            '8301820203820405': [1, [2, 3], [4, 5]],
            'a26161016162820203': {'a': 1, 'b': [2, 3]},
            '5f42010243030405ff': b'\x01\x02\x03\x04\x05',
            '7f657374726561646d696e67ff': 'streaming',
            '9fff': [], '9f018202039f0405ffff': [1, [2, 3], [4, 5]],
            'bf61610161629f0203ffff': {'a': 1, 'b': [2, 3]},
            'd74401020304': b'\x01\x02\x03\x04',  # Expected base16 conversion tag.
        }
        for encoded, expected in vectors.items():
            with self.subTest(encoded=encoded):
                result = self.fallback.loads(bytes.fromhex(encoded))
                self.assertIs(type(result), type(expected))
                self.assertEqual(result, expected)

    def test_extended_values(self):
        self.assertEqual(self.fallback.loads(bytes.fromhex('3a000f423f')), -1000000)
        self.assertEqual(self.fallback.loads(bytes.fromhex('d9d9f7820102')), [1, 2])
        self.assertTrue(math.isnan(self.fallback.loads(bytes.fromhex('f97e00'))))
        self.assertEqual(math.copysign(1, self.fallback.loads(bytes.fromhex('f98000'))), -1)

    def test_rejects_malformed_input(self):
        for encoded in (
            '', '18', '1c', '1f', 'ff', '0001', '62c0ae', '5f6161ff', '5f5fffff',
            '7f61c361a9ff', '9f01', '81ff', 'a101', 'bf01ff', 'c2f6', 'd9d9f7',
            'f817', 'f9ff', '5bffffffffffffffff', '9bffffffffffffffff', 'bbffffffffffffffff',
        ):
            with self.subTest(encoded=encoded), self.assertRaises(ValueError):
                self.fallback.loads(bytes.fromhex(encoded))
        with self.assertRaises(ValueError):
            self.fallback.loads(b'\x81' * 1024 + b'\x00')

    @unittest.skipUnless(native_cbor, 'needs cbor2 as a reference encoder and decoder')
    def test_matches_native_decoder(self):
        self.assertIs(optional_cbor.cbor2, native_cbor)
        value = {1: [None, False, True, 24, 70000, -(2**64), 2**80, -(2**80), -1.5, 1.1],
                 '水': [b'\x00\xff', '', [], {}, {'nested': [1, 2, 3]}]}
        for indefinite in (False, True):
            with self.subTest(indefinite=indefinite):
                encoded = native_cbor.dumps(value, indefinite_containers=indefinite)
                self.assertEqual(self.fallback.loads(encoded), native_cbor.loads(encoded))

    def test_builds_quest_catalog_without_native_decoder(self):
        def toc_line(key, encoded, *, packed=False):
            data = bytes.fromhex(encoded)
            if packed:
                data = zlib.compress(data)
            return f'## X-{key}: {base64.b64encode(data).decode("ascii")}\n'

        with TemporaryDirectory() as directory, patch.object(questdb, 'cbor2', self.fallback):
            addons = Path(directory)
            toc = addons / 'QuestieDB/QuestieDB_Forever.toc'
            toc.parent.mkdir()
            toc.write_text(''.join([
                toc_line('Quest-IDS', '811902bd', packed=True),  # [701]
                toc_line('Quest-701-S', 'a2014e4669656c64204469737061746368041832'),  # {1: b'Field Dispatch', 4: 50}
                toc_line('Quest-701-2', 'a10181182a'),  # {1: [42]}
                toc_line('Npc-42-S', '816a53636f7574204d697261'),  # ['Scout Mira']
                toc_line('Npc-42-7', 'a1181f8182f95100f94c00'),  # {31: [[40.0, 16.0]]}
            ]), encoding='utf-8')
            catalog = questdb.build(addons=addons)

        self.assertIsNotNone(catalog)
        self.assertEqual(catalog['quests'], {701: {'n': 'Field Dispatch', 'rl': 50, 's': {'npc': [42]}}})
        self.assertEqual(catalog['npcs'], {42: {'n': 'Scout Mira', 'at': ['zone 31', 40.0, 16.0]}})

    def test_unpacks_auctionator_prices_without_native_decoder(self):
        data = bytes.fromhex('a11902bda1616d1904d2').decode('latin1')
        with patch.object(snapshot, 'cbor2', self.fallback):
            self.assertEqual(snapshot.unpack(data), {701: {'m': 1234}})
