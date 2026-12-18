import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Installs made-up distributions into `site` (put it on PYTHONPATH). The names exist nowhere else,
// so whatever the real Python environment holds, only these can match.
export function makeFakeSite(site) {
  const dist = (name, version, topLevel, requires = []) => {
    const dir = join(site, `${name.replace(/-/g, '_')}-${version}.dist-info`);
    mkdirSync(dir, { recursive: true });
    const meta = ['Metadata-Version: 2.1', `Name: ${name}`, `Version: ${version}`, ...requires.map((r) => `Requires-Dist: ${r}`)];
    writeFileSync(join(dir, 'METADATA'), meta.join('\n') + '\n');
    // Without top_level.txt, only the RECORD file says which import name the distribution provides.
    // Newer Pythons list only RECORD entries that exist, so the module file is created too.
    if (topLevel) {
      writeFileSync(join(dir, 'top_level.txt'), `${topLevel}\n`);
    } else {
      const mod = `${name.replace(/-/g, '_')}_mod`;
      mkdirSync(join(site, mod));
      writeFileSync(join(site, mod, '__init__.py'), '');
      writeFileSync(join(dir, 'RECORD'), `${mod}/__init__.py,,\n`);
    }
  };
  dist('radar-fake-web', '1.0.0', 'radar_fake_web', ['radar-fake-dep (>=1.0)', 'radar-fake-extra ; extra == "dev"']);
  dist('radar-fake-dep', '2.0.0', 'radar_fake_dep');
  dist('radar-fake-extra', '1.0.0', 'radar_fake_extra');
  dist('radar-fake-img', '5.0.0', 'RFIMG');
  dist('radar-fake-pinned', '1.5.0', 'radar_fake_pinned');
  dist('radar-fake-unused', '1.0.0', 'radar_fake_unused');
  dist('radar-fake-record', '0.1.0', null);
  dist('radar-fake-plugin', '1.0.0', 'radar_fake_plugin', ['radar-fake-extra ; extra == "speed"']);
  // Broken metadata that must not stop the whole read.
  mkdirSync(join(site, 'radar_fake_broken-0.dist-info'));
}

// A project that imports two fake packages (one under a different import name), a local module and the stdlib,
// and whose requirements.txt names fake packages in each state: installed but pinned differently,
// not installed but pinned, and not installed with only a range.
export function makeFakeProject(dir) {
  writeFileSync(join(dir, 'app.py'), 'import os\nimport radar_fake_web\nfrom RFIMG import thing\nimport localmod\nimport radar_fake_record_mod\n');
  writeFileSync(join(dir, 'localmod.py'), 'x = 1\n');
  // A folder that shares a package's name but holds no Python: not a local module, so the import still counts.
  mkdirSync(join(dir, 'docs', 'radar_fake_web'), { recursive: true });
  writeFileSync(join(dir, 'docs', 'radar_fake_web', 'notes.txt'), 'notes\n');
  // A module deeper in the tree with a package's name (like proj/celery.py importing celery): the import still counts.
  mkdirSync(join(dir, 'tools'));
  writeFileSync(join(dir, 'tools', 'radar_fake_web.py'), 'import radar_fake_web\n');
  writeFileSync(
    join(dir, 'requirements.txt'),
    'radar-fake-pinned==1.0.0\nradar_fake_missing_pinned==3.0\nradar-fake-missing>=1\n',
  );
}
