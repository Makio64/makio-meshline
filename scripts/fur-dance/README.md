# Fur Dance clips

The dances of the Fur Dance demo (`demo/src/demos/furDance.js`) are street dance performed by real dancers and motion captured, from the [AIST++](https://google.github.io/aistplusplus_dataset/) dataset. `convert_aist.py` turns an AIST++ motion (SMPL joint rotations at 60 fps) into a small binary clip in `demo/public/fur-dance/`: the world rotation of the twenty joints the dancer uses, the path of the hips on the floor and how high the feet leave it, at 30 fps. `demo/src/utils/furDanceMoves.js` reads them.

| Clip | AIST++ sequence | Genre | Length | Tempo |
| --- | --- | --- | --- | --- |
| `house` | `gHO_sFM_cAll_d21_mHO5_ch20` | House | 28.4 s | 135 bpm |
| `waack` | `gWA_sFM_cAll_d25_mWA0_ch01` | Waack | 48.0 s | 80 bpm |
| `lock` | `gLO_sFM_cAll_d15_mLO2_ch17` | Lock | 38.4 s | 100 bpm |
| `krump` | `gKR_sFM_cAll_d28_mKR2_ch03` | Krump | 38.4 s | 100 bpm |
| `la-hiphop` | `gLH_sFM_cAll_d16_mLH4_ch05` | LA-style hip-hop | 32.0 s | 120 bpm |
| `pop` | `gPO_sFM_cAll_d12_mPO1_ch16` | Pop | 42.6 s | 90 bpm |
| `hiphop` | `gMH_sFM_cAll_d23_mMH3_ch11` | Middle hip-hop | 34.9 s | 110 bpm |
| `jazz` | `gJS_sFM_cAll_d03_mJS3_ch04` | Street jazz | 34.9 s | 110 bpm |
| `ballet-jazz` | `gJB_sFM_cAll_d08_mJB5_ch13` | Ballet jazz | 29.5 s | 130 bpm |

All nine come to 1.6 MB. Each is an advanced (`sFM`) solo, one per genre except Break, chosen from the list `--stats` prints.

## Converting

Download the AIST++ annotations from the dataset's site and unpack them in a folder of their own. Then, from the repository root:

```bash
python3 -I scripts/fur-dance/convert_aist.py <annotations>/motions demo/public/fur-dance gHO_sFM_cAll_d21_mHO5_ch20=house gWA_sFM_cAll_d25_mWA0_ch01=waack gLO_sFM_cAll_d15_mLO2_ch17=lock gKR_sFM_cAll_d28_mKR2_ch03=krump gLH_sFM_cAll_d16_mLH4_ch05=la-hiphop gPO_sFM_cAll_d12_mPO1_ch16=pop gMH_sFM_cAll_d23_mMH3_ch11=hiphop gJS_sFM_cAll_d03_mJS3_ch04=jazz gJB_sFM_cAll_d08_mJB5_ch13=ballet-jazz
```

To look for others, list every advanced sequence with what the choice above went by (length, tempo, travel, crouch, jumps):

```bash
python3 -I scripts/fur-dance/convert_aist.py <annotations>/motions demo/public/fur-dance --stats
```

The motions are Python pickles, and unpickling a file can run code. `safepkl.py` reads them without running any: it only lets through numpy's array and dtype reconstructors, as stand-ins that keep the raw bytes. Needs Python 3 and numpy.

## Credit

AIST++ annotations are licensed by Google LLC under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The clips here are changed from them: resampled to 30 fps, reduced to twenty joints in world space, turned to face +z, and stored as 16-bit integers.

- Ruilong Li, Shan Yang, David A. Ross, Angjoo Kanazawa. *AI Choreographer: Music Conditioned 3D Dance Generation with AIST++.* ICCV 2021.
- Shuhei Tsuchida, Satoru Fukayama, Masahiro Hamasaki, Masataka Goto. *AIST Dance Video Database: Multi-genre, Multi-dancer, and Multi-camera Database for Dance Information Processing.* ISMIR 2019.
