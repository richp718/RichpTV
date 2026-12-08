// Windows: sets the .exe icon and version info without Wine (resedit is pure JavaScript).
// Mac: ad-hoc signs the app (no Apple Developer account yet). Apple Silicon Macs refuse to run code with
// no signature at all; with an ad-hoc one the tester allows it once in System Settings > Privacy & Security.
const fs = require('fs');
const path = require('path');
exports.default = async function afterPack(ctx) {
  if (ctx.electronPlatformName === 'darwin') return adhocSign(ctx);
  if (ctx.electronPlatformName !== 'win32') return;
  const { NtExecutable, NtExecutableResource, Data, Resource } = await import('resedit');
  const name = ctx.packager.appInfo.productFilename;
  const version = ctx.packager.appInfo.version;
  const exePath = path.join(ctx.appOutDir, `${name}.exe`);
  const exe = NtExecutable.from(fs.readFileSync(exePath), { ignoreCert: true });
  const res = NtExecutableResource.from(exe);
  const ico = Data.IconFile.from(fs.readFileSync(path.join(__dirname, '..', 'build', 'icon.ico')));
  const groups = Resource.IconGroupEntry.fromEntries(res.entries);
  const id = groups.length ? groups[0].id : 1;
  const lang = groups.length ? groups[0].lang : 1033;
  Resource.IconGroupEntry.replaceIconsForResource(res.entries, id, lang, ico.icons.map(i => i.data));
  const vi = Resource.VersionInfo.fromEntries(res.entries)[0] || Resource.VersionInfo.createEmpty();
  const [a, b, c] = version.split('.').map(n => parseInt(n, 10) || 0);
  vi.setFileVersion(a, b, c, 0, 1033);
  vi.setProductVersion(a, b, c, 0, 1033);
  vi.setStringValues({ lang: 1033, codepage: 1200 }, {
    FileDescription: 'Cull Studio Pro', ProductName: 'Cull Studio Pro', CompanyName: 'Cull Studio Pro',
    InternalName: 'Cull Studio Pro', OriginalFilename: `${name}.exe`, LegalCopyright: 'Copyright © 2026',
    FileVersion: version, ProductVersion: version
  });
  vi.outputToResourceEntries(res.entries);
  res.outputResource(exe);
  fs.writeFileSync(exePath, Buffer.from(exe.generate()));
  console.log('  • set icon and version info  file=' + exePath);
};

function adhocSign(ctx) {
  const { execFileSync } = require('child_process');
  const app = path.join(ctx.appOutDir, ctx.packager.appInfo.productFilename + '.app');
  for (const b of ['ffmpeg', 'ffprobe']) { // bundled video tools: executable and signed like the rest
    const f = path.join(app, 'Contents', 'Resources', 'ffmpeg', b);
    if (fs.existsSync(f)) { fs.chmodSync(f, 0o755); execFileSync('codesign', ['--force', '--sign', '-', f]); }
  }
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' });
  execFileSync('codesign', ['--verify', '--deep', '--strict', app], { stdio: 'inherit' });
  console.log('  • ad-hoc signed  app=' + app);
}
