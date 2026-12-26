const path = require('path')
const { getDefaultConfig } = require('expo/metro-config')

const projectRoot = __dirname
const workspaceRoot = path.resolve(projectRoot, '..')

const config = getDefaultConfig(projectRoot)

// Share pure ESM domain logic directly from ../src/lib without duplicating math.
config.watchFolders = [path.resolve(workspaceRoot, 'src/lib')]
config.resolver.nodeModulesPaths = [
  path.resolve(projectRoot, 'node_modules'),
  path.resolve(workspaceRoot, 'node_modules'),
]
config.resolver.extraNodeModules = {
  '@jare/core': path.resolve(workspaceRoot, 'src/lib'),
}

module.exports = config
