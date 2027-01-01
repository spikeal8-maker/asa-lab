"""First install contract. No root, apt, systemd, Docker or external network needed."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import types
import unittest
from unittest.mock import Mock, call, patch

TOOLS = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(TOOLS))
from deployment import contracts, fresh_install, releases

SCRIPT = (TOOLS / 'install-linux.sh').read_text(encoding='utf-8')
SHELL = SCRIPT.split("<<'ASA_BOOTSTRAP'\n", 1)[1].split('\nASA_BOOTSTRAP')[0]
PYTHON = SHELL.split("<<'PY'\n", 1)[1].split('\nPY\n')[0]
DIGEST = 'sha256:' + 'd' * 64
REVISION = 'a' * 40
RELEASE = dict(format='asa-deployment-v2', repository=contracts.REPOSITORY, revision=REVISION,
               platform='linux/amd64', schema=100, publicationRunId=42,
               images={name: contracts.REGISTRY + '/' + name + '@' + DIGEST for name in contracts.SERVICES})


def bindings():
    def bind(public, target):
        return dict(host_ip='127.0.0.1', published=str(public), target=target, protocol='tcp')
    return {'services': {
        'web': {'ports': [bind(4610, 8080), bind(4615, 8081)]},
        'scratch': {'ports': [bind(4613, 8080)]},
        'api': {},
    }}


class LinuxBootstrapTests(unittest.TestCase):
    def setUp(self):
        self.module = types.ModuleType('linux_bootstrap')
        # Load definitions only. All Docker/OS call boundaries are replaced before use.
        compile(PYTHON, 'install-linux.sh', 'exec')
        exec(PYTHON.split('\ntry:\n    setup()')[0], vars(self.module))
        self.module.print = Mock()
        self.real_call, self.real_read = self.module.call, self.module.read
        self.module.call = Mock()
        self.module.read = Mock()
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.module.ROOT = Path(tmp.name) / 'app'
        self.module.TOOLS = Path(tmp.name) / 'approved'

    @unittest.skipUnless(os.name == 'posix', 'Bash on Linux')
    def test_shell_blocks_existing_configuration_before_install(self):
        subprocess.run(['bash', '-n'], input=SHELL, text=True, check=True)
        # Only evaluate the guard functions against a temporary installation.
        guards = SHELL.split('preflight()')[0]
        self.module.ROOT.mkdir()
        dangling = self.module.ROOT.parent / 'link'
        dangling.symlink_to('absent')
        for path in (self.module.ROOT, dangling):
            probe = subprocess.run(['bash', '-c', guards + 'absent "$1"', 'test', path],
                                   text=True, capture_output=True)
            self.assertEqual(probe.returncode, 2)
        self.assertIn('flock -n 9', SHELL)
        self.assertIn('preflight\nif [[ $mode == plan ]]', SHELL)
        self.assertIn('0:|1:--plan)', SHELL)
        self.assertIn('4610 4611 4613 4615', SHELL)

    def test_manifest_is_never_run_and_digest_is_not_reselected(self):
        commands = []

        def fake(*args):
            commands.append(args)
            if args[1] == 'pull':
                return 'Digest: ' + DIGEST
            if args[1] == 'create':
                return 'e' * 64
            if args[1] == 'cp':
                args[-1].write_text(json.dumps(RELEASE))
            else:
                self.assertEqual(args, ('docker', 'rm', 'e' * 64))

        self.module.read.side_effect = fake
        self.assertEqual(self.module.select(), (DIGEST, RELEASE))
        self.assertEqual(commands[1], ('docker', 'create', '--network', 'none',
                                       self.module.DEPLOYMENT + '@' + DIGEST, '/not-executed'))
        self.assertEqual([cmd[1] for cmd in commands], ['pull', 'create', 'cp', 'rm'])
        self.module.read.side_effect = ['Digest: ' + DIGEST + '\nDigest: ' + DIGEST]
        with self.assertRaises(SystemExit):
            self.module.select()

    def test_engine_must_be_empty_and_modern(self):
        for at in range(4):
            self.module.read.side_effect = ['linux/amd64 28.1.1', 'v2.39.0'] + [''] * at + ['foreign']
            with self.assertRaises(SystemExit):
                self.module.check_engine()
        self.module.read.side_effect = ['linux/amd64 27.1.1']
        with self.assertRaises(SystemExit):
            self.module.check_engine()
        self.module.call.assert_not_called()

    def test_public_port_or_foreign_network_is_rejected(self):
        self.module.check_ports(bindings())
        for name in ('web', 'scratch'):
            data = bindings()
            data['services'][name]['ports'][0]['host_ip'] = '0.0.0.0'
            with self.assertRaises(SystemExit):
                self.module.check_ports(data)
        for extra in ({'network_mode': 'host'}, {'ports': [{'published': '1234'}]}):
            data = bindings()
            data['services']['api'] = extra
            with self.assertRaises(SystemExit):
                self.module.check_ports(data)

    def test_checkout_requires_ancestry_and_never_adopts_an_existing_directory(self):
        m = self.module
        m.read.return_value = REVISION
        m.checkout(m.ROOT, REVISION)
        self.assertEqual(m.call.call_args_list[1], call('git', '-C', m.ROOT, 'merge-base',
                                                       '--is-ancestor', REVISION, 'refs/remotes/origin/main'))
        m.call.reset_mock()
        with self.assertRaises(FileExistsError):
            m.checkout(m.ROOT, REVISION)
        m.call.assert_not_called()

    @unittest.skipUnless(os.name == 'posix' and shutil.which('git'), 'Linux Git')
    def test_real_offline_checkout_when_main_has_moved_ahead_of_stable(self):
        m = self.module
        origin = m.ROOT.parent / 'origin'
        (origin / 'tools').mkdir(parents=True)
        m.call, m.read = self.real_call, self.real_read
        m.REPO = origin.as_uri()
        env = dict(PATH=os.environ['PATH'], HOME=str(origin.parent), GIT_ALLOW_PROTOCOL='file',
                   GIT_CONFIG_NOSYSTEM='1', GIT_CONFIG_GLOBAL=os.devnull)
        with patch.dict(os.environ, env, clear=True):
            def commit(content):
                (origin / 'tools/asa').write_text(content)
                m.call('git', '-C', origin, 'add', 'tools/asa')
                m.call('git', '-C', origin, '-c', 'user.email=test@example.invalid',
                       '-c', 'user.name=Test', 'commit', '-qm', content)
                return m.read('git', '-C', origin, 'rev-parse', 'HEAD')

            m.call('git', '-C', origin, 'init', '-q', '-b', 'main')
            m.call('git', '-C', origin, 'config', 'uploadpack.allowFilter', 'true')
            stable = commit('stable')
            main = commit('newer')
            for path in (m.TOOLS, m.ROOT):
                m.checkout(path, stable)
                self.assertEqual((path / 'tools/asa').read_text(), 'stable')
                self.assertEqual(m.read('git', '-C', path, 'rev-parse', 'origin/main'), main)
                self.assertEqual(m.read('git', '-C', path, 'status', '--porcelain'), '')

    def test_install_uses_distinct_tools_and_validates_receipt_before_installing_command(self):
        m = self.module
        m.check_engine = Mock()
        m.select = Mock(return_value=(DIGEST, RELEASE))
        m.checkout = Mock(side_effect=lambda path, rev: path.mkdir())
        m.os = Mock(environ={}, chdir=os.chdir)
        m.os.path.lexists.return_value = False
        m.os.stat.return_value.st_gid = 998
        groups = Mock()
        groups.getgrnam.return_value.gr_gid = 910
        m.read.side_effect = [json.dumps(bindings()), 'ASA_LAUNCHER_FORWARD_V1']
        self.addCleanup(os.chdir, Path.cwd())
        self.addCleanup(setattr, sys, 'path', sys.path.copy())

        def fake_install(*args, **kwargs):
            if 'install' in args:
                (m.ROOT / '.asa').mkdir()
                (m.ROOT / '.asa/installed-release.json').write_text(json.dumps(RELEASE))

        m.call.side_effect = fake_install
        with patch.object(fresh_install, 'check_reserved_port') as reserved, \
                patch.object(releases, 'assert_ci') as ci, patch.dict(sys.modules, {'grp': groups}):
            m.setup()
        self.assertEqual(m.checkout.call_args_list, [call(m.TOOLS, REVISION), call(m.ROOT, REVISION)])
        self.assertEqual(reserved.call_args_list, [call(p) for p in (4610, 4611, 4613, 4615)])
        ci.assert_called_once_with(RELEASE)
        group, install, launcher = m.call.call_args_list
        self.assertEqual(group, call('groupadd', '--system', 'asa-log-readers'))
        argv = install.args
        for key, value in (('--deployment-digest', DIGEST), ('--profile', 'production'),
                           ('--collector-mode', 'system-root'), ('--collector-reader-gid', '910')):
            self.assertEqual(argv[argv.index(key) + 1], value)
        self.assertIn(m.TOOLS / 'tools/asa_manager.py', argv)
        self.assertEqual(launcher.kwargs['env']['ASA_INSTALL_ROOT'], str(m.ROOT))
        self.assertIn('--production', launcher.args)

    def test_no_application_checkout_or_install_when_ci_rejects(self):
        m = self.module
        m.check_engine = Mock()
        m.select = Mock(return_value=(DIGEST, RELEASE))
        m.checkout = Mock()
        self.addCleanup(setattr, sys, 'path', sys.path.copy())
        with patch.object(releases, 'assert_ci', side_effect=RuntimeError), self.assertRaises(RuntimeError):
            m.setup()
        m.checkout.assert_called_once_with(m.TOOLS, REVISION)
        m.call.assert_not_called()


if __name__ == '__main__':
    unittest.main()
