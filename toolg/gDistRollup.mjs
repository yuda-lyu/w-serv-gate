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
        'crypto': 'crypto',
        'http': 'http',
    },
    external: [
        'crypto',
        'http',
    ],
})

