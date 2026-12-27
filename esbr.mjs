import fsPr from 'fs/promises';
import pathLib from 'path';
import { createRequire } from 'node:module';

import absDir from 'absdir';
import browserify from 'browserify';
import isStr from 'is-string';
import loMapValues from 'lodash.mapvalues';
import mergeOpt from 'merge-options';
import promisify from 'pify';
import splitOnce from 'split-string-or-buffer-once-pmb';

import pkgMeta from './package.json' with { type: 'json' };


const relPath = absDir(import.meta, '.');


const resolveModulePath = createRequire(import.meta.url).resolve; /*
  We could use import.meta.resolve and transform the resulting file:// URLs
  back to paths, but the MJS resolver rules also differ from traditional CJS
  resolver rules in aspects like filename extension guessing and which global
  module directories to search. Thus, for compatibility, we createRequire. */


function fail(why) { throw new Error(why); }
function ifArg(x, f) { return x && f(x); }
function jsonDeepCopy(orig) { return JSON.parse(JSON.stringify(orig)); }
function logDone() { console.info('Done.'); }


function pathInsideDir(path, dir) {
  if (!path) { fail('pathInsideDir: no path!'); }
  if (!dir) { fail('pathInsideDir: no dir!'); }
  if (Array.isArray(dir)) { return dir.some(d => pathInsideDir(path, d)); }
  return (pathLib.resolve(path) + '/').startsWith(dir + '/');
}


const EX = function esbrowserify(opt) {
  const dbgLv = (+opt.verbosity || 0);
  const srcAbs = pathLib.resolve(String(opt.srcAbs || ''));
  if (dbgLv >= 1) { console.info('Gonna esbrowserify: %s', srcAbs); }

  const babOpt = {
    presets: EX.defaultBabelifyPresets.map(resolveModulePath),
  };
  let brOpt = mergeOpt({
    sourceType: 'module',
    extensions: ['.mjs', '.jsm', '.js'],
    debug: true,
    plugins: [
      'esmify',
    ],
    transform: [].concat(opt.earlyTransform, [
      ['aliasify', Object.assign(EX.defaultAliasifyOpt, opt.aliasify)],
      ['babelify', babOpt],
      ['browserify-css'],
      ['envify', Object.assign(EX.defaultEnvifyVars, opt.envify)],
      'brfs',
    ]).filter(Boolean),
    entries: [],
    require: [].concat(opt.extraPkg).filter(Boolean),
  }, opt.brOpt);

  const fx = {};
  function installFxGetter(name, value) {
    return function installer(x) {
      let v = value;
      if (v === undefined) { v = x; }
      fx['get' + name] = function get() { return v; };
      return x;
    };
  }

  let { minify } = opt;
  if ((minify === undefined) || (minify === true)) {
    minify = EX.defaultMinifier;
  }
  if (minify) { brOpt.transform.push(minify); }

  (function targetPlatform(plat) {
    if (!plat) { return; }
    if (plat === 'browser') { return; }
    if (plat === 'nodejs') {
      brOpt.node = true;
      return;
    }
    fail('Unsupported target platform: ' + plat);
  }(opt.targetPlatform));

  let pr = Promise.resolve();

  if (pathLib.basename(srcAbs) === 'package.json') {
    pr = pr.then(fsPr.readFile.bind(null, srcAbs)).then(JSON.parse);
    pr = pr.then(function addDeps(pkgManif) {
      function addOneDep(dep) { brOpt.require.push(dep); }
      Object.keys(pkgManif.dependencies || false).sort().forEach(addOneDep);
    });
  } else {
    brOpt.entries.push(srcAbs);
  }

  pr = pr.then(opt.onBeforeRefine);

  pr = pr.then(function actuallyBrowserifyForRealNow() {
    ifArg(opt.refineBrOpt, function refine(f) { brOpt = f(brOpt) || brOpt; });
    brOpt.transform = brOpt.transform.map(EX.resolveTransform);
    installFxGetter('EffectiveBrowserifyConfig')(brOpt);
    return EX.promisingBrowserify(brOpt, opt);
  });

  pr = pr.then(installFxGetter('UnstringifiedCode'));
  pr = pr.then(opt.onBeforeStringifyCode);
  pr = pr.then(String);
  pr = pr.then(installFxGetter('StringifiedCode'));
  pr = pr.then(opt.onAfterStringifyCode);

  if (!opt.sourceMap) { pr = pr.then(EX.discardSourceMap); } /*
    sourceMap is discarded by default because it might leak dev machine paths,
    which may be a security and/or privacy concern. */

  ifArg(opt.saveAs, function maybeSave(saveAs) {
    const destAbs = pathLib.resolve(srcAbs, '..', saveAs);
    pr = pr.then(EX.saveBundleAs.bind(null, dbgLv, destAbs));
    pr = pr.then(opt.onSaved);
  });

  pr = pr.then(opt.onDone);
  pr.fx = fx;
  return pr;
};


Object.assign(EX, {
  pkgName: pkgMeta.name,
  esbrDir: relPath('.'),


  safeSubdirs: [
    'fx/stubs',
    'tmp.testcases',
  ].map(sub => relPath('./' + sub)),


  defaultBabelifyPresets: [
    '@babel/preset-env',
  ],


  defaultMinifier: ['uglifyify', { global: true }],


  defaultEnvifyVars: (function defaultEnvifyVars() {
    const v = {};
    const usc = '_';
    v[usc] = 'purge';
    return v;
  }()),


  defaultAliasifyOpt: (function decideDefaultAliasifyOpt() {
    const ali = {};
    const rpl = {};
    return { aliases: ali, replacements: rpl, verbose: false };
  }()),


  resolveTransform: function reso(x) {
    if (isStr(x)) { return resolveModulePath(x); }
    if (Array.isArray(x) && (x.length >= 1)) {
      return [reso(x[0])].concat(x.slice(1));
    }
    return x;
  },


  promisingBrowserify: promisify(function startBundling(brOpt, opt, next) {
    const brfy = browserify(jsonDeepCopy(brOpt)); /*
      Deep-copy because browserify seems (@2023-04-15) to modify the config
      inplace in a way that creates loops. */
    brfy.on('file', function warnSelfRequire(absPath, id) {
      // Allow require-ing our stubs, assuming they will be dealt with later:
      if (pathInsideDir(absPath, EX.safeSubdirs)) { return; }
      // Disallow require-ing anything else from esbr because that would
      // probably be an accident:
      if (pathInsideDir(absPath, EX.esbrDir)) {
        fail('Source is trying to require ' + absPath + ' as ' + id);
      }
      // Require for anything outside esbr: Not our problem.
    });
    loMapValues(opt.on || {}, function install(f, ev) { brfy.on(ev, f); });
    brfy.bundle(function unmute(err, data) {
      /* Browserify seems to silently discard any errors from this callback,
        so let's use setImmediate to break free: */
      setImmediate(function uncaught() { return next(err, data); });
    });
  }),


  saveBundleAs(dbgLv, destPath, code) {
    if (dbgLv >= 1) {
      console.info('Write %s bytes to: %s', code.length, destPath);
    }
    if (!code) { fail('Empty bundle!'); }
    let pr = fsPr.writeFile(destPath, code, { encoding: 'UTF-8' });
    if (dbgLv >= 1) { pr = pr.then(logDone); }
    return pr;
  },


  discardSourceMap(code) {
    return splitOnce.last('\n//# sourceMappingURL=data:', code)[0];
  },
















});




export default EX;
