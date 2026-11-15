import { createRequire } from 'node:module'
import path from 'node:path'

import vue from '@vitejs/plugin-vue'
import AutoImport from 'unplugin-auto-import/vite'
// Allow to auto import the components, making the code much more clean and light
import Components from 'unplugin-vue-components/vite'
import { defineConfig } from 'vite'
import { brotliSizePlugin } from 'vite-plugin-brotli-size'
import mkcert from 'vite-plugin-mkcert'
import { qrcode } from 'vite-plugin-qrcode'

import demoSeo from './seo.js'

const three = path.resolve( createRequire( import.meta.url ).resolve( 'three' ), '../..' )

// https://vitejs.dev/config/
export default defineConfig( ( { command } ) => ( {
	plugins: [
		mkcert(),
		Components( {
			/* options https://github.com/antfu/unplugin-vue-components */
			deep: true,
			directives: false,
		} ),
		AutoImport( {
			/* options https://github.com/antfu/unplugin-auto-import */
			include: [/\.[tj]sx?$/, /\.vue$/, /\.vue\?vue/, /\.md$/],
			imports: ['vue', 'vue-router'],
			vueTemplate: true,
			eslintrc: {
				enabled: true,
			},
		} ),
		vue(),
		qrcode(),
		brotliSizePlugin(),
		demoSeo(),
	],
	build: {
		target: 'esnext',
		emptyOutDir: true,
		sourcemap: true,
		rollupOptions: {
			output: {
				manualChunks: undefined
			}
		},
		minify: 'terser',
		terserOptions: {
			mangle: {
				keep_fnames: true,
				reserved: ['p']
			},
			compress: {
				keep_fnames: true
			}
		}
	},
	esbuild: {
		keepNames: true,
		legalComments: 'none',
	},
	optimizeDeps: {
		exclude: ['three/addons/inspector/Inspector.js'],
	},
	base: process.env.NODE_ENV === 'production' ? '/' : '/',
	resolve: {
		dedupe: ['three'],
		alias: [
			{ find: '@', replacement: path.resolve( import.meta.dirname, './src' ) },
			// Built from three's sources so unused modules tree-shake cleanly, with a renderer
			// that downloads the WebGL2 backend only when WebGPU is unavailable or `?webgl` is asked for.
			...( command === 'build' ? [
				{ find: /^three\/webgpu$/, replacement: path.resolve( import.meta.dirname, './src/standalone/threeWebGPU.js' ) },
				{ find: /^three\/tsl$/, replacement: path.join( three, 'src/nodes/TSL.js' ) },
				{ find: /^three$/, replacement: path.join( three, 'src/Three.Core.js' ) },
			] : [] ),
		],
		extensions: ['.mjs', '.js', '.ts', '.jsx', '.tsx', '.json', '.vue', '.styl'],
	},
	server: {
		https: true,
		port: 3000,
		strictPort: false
	},
} ) )
