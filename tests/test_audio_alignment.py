# AniLink-Obsidian
# Copyright (C) 2026 北漠海 (beimohai)
#
# This program is free software: you can redistribute it and/or modify
# it under the terms of the GNU Affero General Public License as published by
# the Free Software Foundation, either version 3 of the License, or
# (at your option) any later version.
#
# This program is distributed in the hope that it will be useful,
# but WITHOUT ANY WARRANTY; without even the implied warranty of
# MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
# GNU Affero General Public License for more details.
#
# You should have received a copy of the GNU Affero General Public License
# along with this program. If not, see <https://www.gnu.org/licenses/>.

import importlib.util
from pathlib import Path
import unittest
import json
import numpy as np

spec = importlib.util.spec_from_file_location('align_audio', Path(__file__).parents[1] / 'scripts' / 'align-audio.py')
alignment = importlib.util.module_from_spec(spec)
spec.loader.exec_module(alignment)


class OpeningAlignmentTests(unittest.TestCase):
    def test_unrelated_trailing_video_does_not_affect_alignment(self):
        rate = 2000
        rng = np.random.default_rng(123)
        opening = rng.normal(size=180 * rate)
        target = np.concatenate([np.zeros(rate), opening])
        first = alignment.align_spectral(opening, target)
        extended = alignment.align_spectral(
            np.concatenate([opening, rng.normal(size=120 * rate)]),
            np.concatenate([target, rng.normal(size=90 * rate)]),
        )
        json.dumps(first)
        json.dumps(extended)
        self.assertIsInstance(first['retried'], bool)
        self.assertAlmostEqual(first['offsetSeconds'], 1.0, places=2)
        self.assertEqual(first, extended)
        self.assertTrue(all(anchor['source'] + 8 <= 180 and anchor['target'] + 8 <= 180 for anchor in extended['anchors']))

    def test_an_unmatched_opening_sample_triggers_retry(self):
        rate = 2000
        rng = np.random.default_rng(789)
        source = rng.normal(size=180 * rate)
        target = source.copy()
        target[80 * rate:100 * rate] = rng.normal(size=20 * rate)
        result = alignment.align_spectral(source, target)
        self.assertTrue(result['retried'])
        self.assertEqual(len(result['anchors']) + len(result['rejectedAnchors']), 6)
        self.assertGreaterEqual(len(result['anchors']), 3)
        self.assertAlmostEqual(result['offsetSeconds'], 0, places=2)

    def test_short_opening_is_rejected(self):
        with self.assertRaisesRegex(ValueError, '24 seconds'):
            alignment.align_spectral(np.ones(2000), np.ones(2000))

    def test_unrelated_openings_are_rejected(self):
        rng = np.random.default_rng(456)
        with self.assertRaisesRegex(ValueError, 'confidence'):
            alignment.align_spectral(rng.normal(size=60 * 2000), rng.normal(size=60 * 2000))

    def test_same_episode_requires_matching_scenes_after_the_opening(self):
        rate = 2000
        rng = np.random.default_rng(305)
        source = rng.normal(size=660 * rate)
        def reader(signal):
            return lambda start, duration: signal[int(start * rate):int((start + duration) * rate)]
        delay = 11
        shifted = np.concatenate([np.zeros(delay * rate), source])
        verified = alignment.verify_episode(reader(source), reader(shifted), opening_offset=delay)
        self.assertAlmostEqual(verified['offsetSeconds'], delay, places=2)
        self.assertEqual(len(verified['anchors']), 3)
        other = source.copy()
        other[180 * rate:] = rng.normal(size=480 * rate)
        self.assertEqual(alignment.align_spectral(source, other)['offsetSeconds'], 0)
        with self.assertRaisesRegex(ValueError, 'Episode audio does not match'):
            alignment.verify_episode(reader(source), reader(other))


if __name__ == '__main__':
    unittest.main()
