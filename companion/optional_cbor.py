"""Decode addon tables with cbor2 when installed, or with the bundled reader."""

import struct
from types import SimpleNamespace


_MAX_DEPTH = 128
_FLOAT_FORMATS = {25: (2, '>e'), 26: (4, '>f'), 27: (8, '>d')}


class _Decoder:
    def __init__(self, data):
        self.data = data
        self.offset = 0

    def _read(self, size):
        end = self.offset + size
        if end > len(self.data):
            raise ValueError('Truncated CBOR data')
        value = self.data[self.offset:end]
        self.offset = end
        return value

    def _byte(self):
        if self.offset == len(self.data):
            raise ValueError('Truncated CBOR data')
        value = self.data[self.offset]
        self.offset += 1
        return value

    def _argument(self, info):
        if info < 24:
            return info
        if info <= 27:
            return int.from_bytes(self._read(1 << (info - 24)), 'big')
        raise ValueError('Invalid CBOR argument')

    def _consume_break(self):
        if self.offset < len(self.data) and self.data[self.offset] == 0xff:
            self.offset += 1
            return True
        return False

    def _entries(self, count, min_bytes):
        if count is None:
            while not self._consume_break():
                yield
        else:
            # An item always starts with a byte, and a map entry starts two items.
            if count * min_bytes > len(self.data) - self.offset:
                raise ValueError('Truncated CBOR container')
            yield from range(count)

    def _string_chunk(self, major, info):
        data = self._read(self._argument(info))
        return data.decode('utf-8') if major == 3 else data

    def _string(self, major, info):
        if info != 31:
            return self._string_chunk(major, info)
        chunks = []
        while not self._consume_break():
            head = self._byte()
            if head >> 5 != major:
                raise ValueError('Invalid CBOR string chunk')
            # Each chunk must have a definite length and valid UTF-8 for text.
            chunks.append(self._string_chunk(major, head & 31))
        return ''.join(chunks) if major == 3 else b''.join(chunks)

    def _simple(self, info):
        if 20 <= info <= 23:
            # Map both null and undefined to None for addon data.
            return (False, True, None, None)[info - 20]
        if info in _FLOAT_FORMATS:
            size, fmt = _FLOAT_FORMATS[info]
            return struct.unpack(fmt, self._read(size))[0]
        if info == 24 and self._byte() < 32:
            raise ValueError('Invalid CBOR simple value')
        raise ValueError('Unsupported CBOR simple value or unexpected break')

    def item(self, depth=0):
        if depth >= _MAX_DEPTH:
            raise ValueError('CBOR nesting limit exceeded')
        major, info = divmod(self._byte(), 32)
        if major in (2, 3):
            return self._string(major, info)
        if major == 7:
            return self._simple(info)
        argument = None if info == 31 and major in (4, 5) else self._argument(info)
        if major == 0:
            return argument
        if major == 1:
            return -1 - argument
        if major == 4:
            return [self.item(depth + 1) for _ in self._entries(argument, 1)]
        if major == 5:
            result = {}
            for _ in self._entries(argument, 2):
                key = self.item(depth + 1)
                value = self.item(depth + 1)
                try:
                    result[key] = value
                except TypeError as exc:
                    raise ValueError('Unsupported CBOR map key') from exc
            return result

        value = self.item(depth + 1)
        if argument in (2, 3):  # Positive and negative bignums.
            if not isinstance(value, bytes):
                raise ValueError('Invalid CBOR bignum')
            magnitude = int.from_bytes(value, 'big')
            return magnitude if argument == 2 else -1 - magnitude
        # Self-described CBOR and other tags preserve the underlying addon value.
        return value


def _loads(data):
    decoder = _Decoder(data)
    value = decoder.item()
    if decoder.offset != len(data):
        raise ValueError('Trailing data after CBOR item')
    return value


try:
    import cbor2
except ImportError:
    cbor2 = SimpleNamespace(loads=_loads)
