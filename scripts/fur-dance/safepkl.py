"""Reads AIST++ motion pickles without running any of their code: only numpy's array and dtype
reconstructors are allowed, and they are stand-ins that keep the raw bytes."""
import pickle
import numpy as np


class FakeDtype:
	def __init__( self, kind, align=False, copy=True ):
		self.kind = kind
		self.state = None

	def __setstate__( self, state ):
		self.state = state

	def to_numpy( self ):
		order = self.state[1] if self.state else '<'
		return np.dtype( ( order if order in '<>' else '' ) + self.kind )


class FakeArray:
	def __setstate__( self, state ):
		_, self.shape, self.dtype, self.fortran, self.raw = state

	def to_numpy( self ):
		if not isinstance( self.raw, ( bytes, bytearray ) ):
			raise ValueError( 'object arrays are not allowed' )
		array = np.frombuffer( self.raw, dtype=self.dtype.to_numpy() )
		return array.reshape( self.shape, order='F' if self.fortran else 'C' ).copy()


def _reconstruct( cls, shape, typecode ):
	return FakeArray()


def _scalar( dtype, raw ):
	return np.frombuffer( raw, dtype=dtype.to_numpy() )[0].item()


ALLOWED = {
	( 'numpy.core.multiarray', '_reconstruct' ): _reconstruct,
	( 'numpy._core.multiarray', '_reconstruct' ): _reconstruct,
	( 'numpy.core.multiarray', 'scalar' ): _scalar,
	( 'numpy._core.multiarray', 'scalar' ): _scalar,
	( 'numpy', 'ndarray' ): FakeArray,
	( 'numpy', 'dtype' ): FakeDtype,
}


class SafeUnpickler( pickle.Unpickler ):
	def find_class( self, module, name ):
		if ( module, name ) in ALLOWED:
			return ALLOWED[( module, name )]
		raise pickle.UnpicklingError( f'blocked {module}.{name}' )


def load( path ):
	with open( path, 'rb' ) as file:
		data = SafeUnpickler( file ).load()
	return { key: value.to_numpy() if isinstance( value, FakeArray ) else value for key, value in data.items() }
