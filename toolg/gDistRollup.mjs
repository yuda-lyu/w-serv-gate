import rollupFiles from 'w-package-tools/src/rollupFiles.mjs'


let fdSrc = './src'
let fdTar = './dist'


rollupFiles({
    fns: 'createServGate.mjs',
    fdSrc,
    fdTar,
    hookNameDist: () => 'w-serv-gate',
    // nameDistType: 'kebabCase', //直接由hookNameDist給予
    runin: 'nodejs',
    globals: {
        'async_hooks': 'async_hooks',
        'crypto': 'crypto',
        'http': 'http',
    },
    external: [
        'async_hooks',
        'crypto',
        'http',
    ],
})

