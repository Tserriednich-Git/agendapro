import { copyFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import webpack from 'webpack';

const root = fileURLToPath(new URL('../', import.meta.url));
const assets = fileURLToPath(new URL('../dist/assets/', import.meta.url));
await mkdir(assets, { recursive: true });
const compiler = webpack({
  mode: 'production',
  context: root,
  entry: './ui/main.jsx',
  output: { path: assets, filename: 'app.js' },
  module: { rules: [{ test: /[.]jsx$/, exclude: /node_modules/, use: {
    loader: 'babel-loader', options: { presets: [['@babel/preset-react', { runtime: 'automatic' }]] }
  } }] }
});
try {
  const stats = await new Promise((accept, reject) => compiler.run((error, info) => error ? reject(error) : accept(info)));
  if (stats.hasErrors()) throw new Error(stats.toString({ all: false, errors: true }));
  console.log(stats.toString({ assets: true, colors: false, modules: false }));
  await copyFile(new URL('../index.html', import.meta.url), new URL('../dist/index.html', import.meta.url));
  await copyFile(new URL('../ui/styles.css', import.meta.url), new URL('../dist/assets/styles.css', import.meta.url));
} finally {
  await new Promise((accept, reject) => compiler.close(error => error ? reject(error) : accept()));
}
