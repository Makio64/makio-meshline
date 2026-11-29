"""
Converts AIST++ dance motions (SMPL joint rotations at 60 fps) into the small binary clips Fur
Dance plays: the world rotation of the twenty joints its dancer uses, the path of the hips on
the floor and how high the feet leave it, at 30 fps, facing +z.

AIST++ annotations are licensed by Google LLC under CC BY 4.0:
https://google.github.io/aistplusplus_dataset/factsfigures.html

	python3 -I scripts/fur-dance/convert_aist.py <motions folder> <output folder> [--stats] [name=id ...]

`--stats` prints a line per sequence (length, tempo, travel, crouch, jumps) to choose from.
Each sequence `name` is written as <output>/<id>.bin (Fur Dance's are listed in its README.md):

	header	'FDM1', uint16 version, uint16 joints, uint32 frames, float32 fps, bpm, first beat (s)
	rest	joints × 3 float32: the direction each joint's bone points in the SMPL rest pose
	frames	frames × ( joints × 4 + 3 ) int16: each joint's world rotation (x, y, z, w × 32767),
		then the hips on the floor (x, z in mm) and how high the lowest foot is (mm)
"""
import glob
import os
import struct
import sys

import numpy as np

sys.dont_write_bytecode = True  # no __pycache__ left beside the scripts
sys.path.insert( 0, os.path.dirname( os.path.abspath( __file__ ) ) )
from safepkl import load  # noqa: E402

# The SMPL kinematic tree and the rest offset of each joint from its parent, in metres.
PARENTS = [-1, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 9, 9, 12, 13, 14, 16, 17, 18, 19, 20, 21]
OFFSETS = np.array( [
	[0, 0, 0], [0.05858, -0.08228, -0.01766], [-0.06030, -0.09051, -0.01354], [0.00443, 0.12440, -0.03838],
	[0.04345, -0.38647, 0.00800], [-0.04325, -0.38368, -0.00484], [0.00448, 0.13795, 0.02682],
	[-0.01479, -0.42687, -0.03743], [0.01905, -0.42004, -0.03456], [-0.00226, 0.05603, 0.00285],
	[0.04105, -0.06029, 0.12204], [-0.03483, -0.06210, 0.13032], [-0.01339, 0.21163, -0.03347],
	[0.07170, 0.11400, -0.01889], [-0.08295, 0.11247, -0.02370], [0.01011, 0.08893, 0.05040],
	[0.12292, 0.04520, -0.01904], [-0.11302, 0.04685, -0.00847], [0.25542, -0.01564, -0.02294],
	[-0.26090, -0.01433, -0.03124], [0.26608, 0.01271, -0.00737], [-0.26915, 0.00680, -0.00602],
	[0.08869, -0.00867, -0.01020], [-0.08875, -0.00961, -0.00845],
] )
# The joints written, in order, and the child each one's bone points to (-1: none).
NAMES = ['pelvis', 'spine1', 'spine2', 'spine3', 'neck', 'head', 'collarL', 'collarR', 'shoulderL', 'shoulderR',
	'elbowL', 'elbowR', 'wristL', 'wristR', 'hipL', 'hipR', 'kneeL', 'kneeR', 'ankleL', 'ankleR']
OUT = [0, 3, 6, 9, 12, 15, 13, 14, 16, 17, 18, 19, 20, 21, 1, 2, 4, 5, 7, 8]
CHILD = {0: -1, 3: 6, 6: 9, 9: 12, 12: 15, 15: -1, 13: 16, 14: 17, 16: 18, 17: 19, 18: 20, 19: 21, 20: 22, 21: 23,
	1: 4, 2: 5, 4: 7, 5: 8, 7: 10, 8: 11}
ANKLES, TOES = [7, 8], [10, 11]
# The tempo of each piece of music: 80 to 130 bpm for most genres, 110 to 135 for house.
GENRE_TEMPI = {'HO': [110, 115, 120, 125, 130, 135]}
SOURCE_FPS, FPS = 60, 30


def rodrigues( axis_angle ):
	angle = np.linalg.norm( axis_angle, axis=-1, keepdims=True )
	axis = axis_angle / np.maximum( angle, 1e-8 )
	x, y, z = axis[..., 0], axis[..., 1], axis[..., 2]
	zero = np.zeros_like( x )
	k = np.stack( [zero, -z, y, z, zero, -x, -y, x, zero], -1 ).reshape( axis.shape[:-1] + ( 3, 3 ) )
	s, c = np.sin( angle )[..., None], np.cos( angle )[..., None]
	return np.eye( 3 ) + s * k + ( 1 - c ) * ( k @ k )


def to_quaternions( m ):
	"""Rotation matrices (..., 3, 3) to quaternions (..., 4) as x, y, z, w."""
	w = np.sqrt( np.maximum( 0, 1 + m[..., 0, 0] + m[..., 1, 1] + m[..., 2, 2] ) ) / 2
	x = np.sqrt( np.maximum( 0, 1 + m[..., 0, 0] - m[..., 1, 1] - m[..., 2, 2] ) ) / 2
	y = np.sqrt( np.maximum( 0, 1 - m[..., 0, 0] + m[..., 1, 1] - m[..., 2, 2] ) ) / 2
	z = np.sqrt( np.maximum( 0, 1 - m[..., 0, 0] - m[..., 1, 1] + m[..., 2, 2] ) ) / 2
	x = np.copysign( x, m[..., 2, 1] - m[..., 1, 2] )
	y = np.copysign( y, m[..., 0, 2] - m[..., 2, 0] )
	z = np.copysign( z, m[..., 1, 0] - m[..., 0, 1] )
	q = np.stack( [x, y, z, w], -1 )
	return q / np.linalg.norm( q, axis=-1, keepdims=True )


def forward( poses, trans ):
	"""World rotations and positions of the 24 joints for every frame."""
	local = rodrigues( poses.reshape( len( poses ), 24, 3 ) )
	world = np.zeros_like( local )
	places = np.zeros( ( len( poses ), 24, 3 ) )
	for joint, parent in enumerate( PARENTS ):
		if parent < 0:
			world[:, joint] = local[:, joint]
			places[:, joint] = trans
		else:
			world[:, joint] = world[:, parent] @ local[:, joint]
			places[:, joint] = places[:, parent] + ( world[:, parent] @ OFFSETS[joint] )
	return world, places


def tempo_of( name, speed ):
	"""The music's tempo from the sequence name, and the first beat that best meets the moments
	the dancer is stillest (the hits of a dance, AIST++'s kinematic beats)."""
	music = name.split( '_' )[4]
	genre, piece = music[1:3], int( music[3] )
	bpm = ( GENRE_TEMPI.get( genre ) or [80, 90, 100, 110, 120, 130] )[piece]
	kernel = np.exp( -0.5 * ( np.arange( -6, 7 ) / 2.5 ) ** 2 )
	smooth = np.convolve( speed, kernel / kernel.sum(), mode='same' )
	hits = np.array( [i for i in range( 1, len( smooth ) - 1 ) if smooth[i] < smooth[i - 1] and smooth[i] <= smooth[i + 1]] ) / SOURCE_FPS
	period = 60 / bpm
	best, first = -1, 0.0
	for offset in np.arange( 0, period, 1 / SOURCE_FPS ):
		off = ( hits - offset + period / 2 ) % period - period / 2
		score = np.exp( -0.5 * ( off / 0.06 ) ** 2 ).sum()
		if score > best:
			best, first = score, offset
	return bpm, float( first ), best / max( len( hits ), 1 )


def convert( path ):
	data = load( path )
	name = os.path.basename( path )[:-4]
	poses = data['smpl_poses'].astype( np.float64 )
	trans = data['smpl_trans'].astype( np.float64 ) / float( np.ravel( data['smpl_scaling'] )[0] )
	world, places = forward( poses, trans )

	# Face +z on average: the pelvis's forward direction, averaged round the circle.
	forward_dir = world[:, 0] @ np.array( [0, 0, 1.0] )
	yaw = np.arctan2( np.sin( np.arctan2( forward_dir[:, 0], forward_dir[:, 2] ) ).mean(), np.cos( np.arctan2( forward_dir[:, 0], forward_dir[:, 2] ) ).mean() )
	c, s = np.cos( -yaw ), np.sin( -yaw )
	align = np.array( [[c, 0, s], [0, 1, 0], [-s, 0, c]] )
	world = align @ world
	places = places @ align.T

	# The lowest foot each frame, from the ankle and the toes, above the floor it dances on.
	low = np.minimum( places[:, ANKLES, 1].min( 1 ) - 0.075, places[:, TOES, 1].min( 1 ) - 0.025 )
	floor = np.percentile( low, 3 )
	lift = np.clip( low - floor, 0, None )
	hips = places[:, 0, [0, 2]]
	hips = hips - ( hips.min( 0 ) + hips.max( 0 ) ) / 2
	speed = np.linalg.norm( np.diff( places, axis=0 ), axis=-1 ).mean( 1 ) * SOURCE_FPS
	bpm, first, fit = tempo_of( name, np.append( speed, speed[-1] ) )

	stats = {
		'name': name, 'seconds': len( poses ) / SOURCE_FPS, 'bpm': bpm, 'first': first, 'fit': fit,
		'travel': float( np.linalg.norm( hips, axis=1 ).max() ),
		'crouch': float( ( places[:, 0, 1] - floor ).min() ), 'stand': float( np.median( places[:, 0, 1] - floor ) ),
		'jump': float( lift.max() ), 'speed': float( speed.mean() ),
		'head': float( ( places[:, 15, 1] - floor ).min() ),
	}

	keep = slice( 0, None, SOURCE_FPS // FPS )
	quaternions = to_quaternions( world[keep][:, OUT] )
	# Neighbouring frames on the same side of the sphere, so they blend the short way round.
	for frame in range( 1, len( quaternions ) ):
		flip = ( quaternions[frame] * quaternions[frame - 1] ).sum( -1 ) < 0
		quaternions[frame, flip] *= -1
	rest = np.array( [OFFSETS[CHILD[j]] / np.linalg.norm( OFFSETS[CHILD[j]] ) if CHILD[j] >= 0 else [0, 1.0, 0] for j in OUT] )
	frames = len( quaternions )
	packed = np.concatenate( [
		np.round( quaternions.reshape( frames, -1 ) * 32767 ),
		np.round( hips[keep] * 1000 ),
		np.round( lift[keep, None] * 1000 ),
	], 1 ).astype( '<i2' )
	header = b'FDM1' + struct.pack( '<HHIfff', 1, len( OUT ), frames, FPS, bpm, first )
	return name, stats, header + rest.astype( '<f4' ).tobytes() + packed.tobytes()


def main():
	args = sys.argv[1:]
	folder, output = args[0], args[1]
	show = '--stats' in args
	ids = dict( arg.split( '=' ) for arg in args[2:] if not arg.startswith( '--' ) )
	paths = [os.path.join( folder, f'{name}.pkl' ) for name in ids] or sorted( glob.glob( os.path.join( folder, '*_sFM_*.pkl' ) ) )
	for path in paths:
		name, stats, blob = convert( path )
		if show:
			print( '{name:28s} {seconds:5.1f}s {bpm:3d}bpm first {first:4.2f} fit {fit:4.2f} travel {travel:4.2f} '
				'stand {stand:4.2f} crouch {crouch:4.2f} head {head:4.2f} jump {jump:4.2f} speed {speed:4.2f}'.format( **stats ) )
		if ids:
			os.makedirs( output, exist_ok=True )
			with open( os.path.join( output, f'{ids[name]}.bin' ), 'wb' ) as file:
				file.write( blob )


if __name__ == '__main__':
	main()
