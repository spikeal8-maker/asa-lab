"""Disposable Linux CI only: boot prebuilt images, export, restore and check login."""

import http.client
import json
import os
from pathlib import Path
import shutil
import sys
import tempfile
import subprocess
import tarfile
import time
import urllib.request
import getpass
import uuid

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from asa_manager import first_environment
from deployment.backup import export_backup, restore_check
from deployment.contracts import require, verify_backup
from deployment.releases import apply_release_environment, validate_resolved_images
from deployment.system import Installation, run
from deployment.collector import reader_probe, verify_effective_exec, verify_effective_empty
from deployment.ci_collector_cleanup import cleanup_collector, finish_cleanup
from deployment.ci_collector_fixture import copy_collector_fixture

require(os.environ.get("GITHUB_ACTIONS") == "true", "CI_ONLY", "This test is only allowed in an isolated GitHub runner.")
release = json.loads(Path(sys.argv[1]).read_text())
source = Path.cwd()
with tempfile.TemporaryDirectory(prefix="asa-delivery-") as directory:
    root = Path(directory)
    # Own the host diagnostic path before Docker mounts it; otherwise Docker
    # creates root-owned parents that the runner cannot clean up afterwards.
    (root / ".asa" / "diagnostics" / "store").mkdir(parents=True)
    for file in ("compose.yaml", "compose.dev.yaml"):
        shutil.copyfile(source / file, root / file)
    copy_collector_fixture(source, root)
    first_environment(root, "dev")
    env = root / ".env"
    env.write_text(env.read_text().replace("COMPOSE_PROJECT_NAME=asa-lab-dev", "COMPOSE_PROJECT_NAME=asa-lab-ci-delivery"))
    install = Installation(root, "dev")
    # Existing sudo permission is a property of the disposable GitHub runner,
    # not an automatic privilege elevation performed by the product manager.
    operator = getpass.getuser()
    collector_cli = ['sudo', '-n', 'env', 'SUDO_USER=' + operator, 'PYTHONDONTWRITEBYTECODE=1', sys.executable, str(root / 'tools/log_collector.py')]
    run(collector_cli + ['prepare', '--root', str(root), '--profile', 'dev'])
    install = Installation(root, 'dev')
    apply_release_environment(install, release)
    validate_resolved_images(install, release)
    try:
        install.compose("up", "-d", "--no-build")
        install.wait_ready(release["revision"], release["schema"])
        if "search" in release["images"]:
            # Execute the real pinned SearXNG loader, without an upstream query.
            # Never print the signing secret or whole effective configuration.
            metadata = json.loads(install.compose("exec", "-T", "search", "/usr/local/searxng/.venv/bin/python", "-c",
                "import json; from asa_search_app import upstream_app; from searx import settings; from searx.engines import engines; print(json.dumps({'engines':list(engines),'formats':settings['search']['formats'],'safeSearch':settings['search']['safe_search'],'defaultLanguage':settings['search']['default_lang'],'supportsRussian': 'ru-RU' in settings['search']['languages']}))",
                capture=True))
            require(set(metadata["engines"]) == {"bing", "duckduckgo", "wikipedia", "bing images", "duckduckgo images", "google news"}
                    and metadata["formats"] == ["json"] and metadata["safeSearch"] == 2
                    and metadata["defaultLanguage"] == "ru-RU" and metadata["supportsRussian"] is True,
                    "SEARCH_COMPONENT", "Search runtime differs from the closed free-engine configuration.")
            install.compose("exec", "-T", "search", "/usr/local/searxng/.venv/bin/python", "-c",
                            "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8080/healthz?asa_privacy=synthetic-search-log-canary',timeout=3).read()", capture=True)
            require("synthetic-search-log-canary" not in install.compose("logs", "--no-color", "search", capture=True),
                    "SEARCH_PRIVACY", "Search access logging exposes query values.")
            search_probe = json.loads(install.compose("exec", "-T", "search", "/usr/local/searxng/.venv/bin/python", "-c",
                "import json,urllib.parse,urllib.request; q=urllib.parse.urlencode({'q':'Москва','format':'json','language':'ru-RU','safesearch':'2','categories':'general'}); print(urllib.request.urlopen('http://127.0.0.1:8080/search?'+q,timeout=20).read().decode())", capture=True))
            require(search_probe.get("query") == "Москва" and isinstance(search_probe.get("results"), list),
                    "SEARCH_JSON", "Russian search request did not return the documented JSON response.")
            print("SEARCH_COMPONENT_SMOKE PASS: pinned runtime, closed free engines, ru-RU JSON and safe-search")
            print("SEARCH_UPSTREAM_RESULT_COUNT " + str(len(search_probe["results"])) + "; availability is not a quality/SLA acceptance")
        # Prove actual API-owned evidence before any OS runner is started.
        marker = str(uuid.uuid4())
        request_script = "fetch('http://127.0.0.1:4611/api/auth/local-preview/config',{headers:{'x-asa-client-attempt-id':process.argv[1]}}).then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"
        install.compose('exec', '-T', 'api', 'node', '-e', request_script, marker)
        native_script = """(async()=>{
          const {queryLogs}=require('/app/dist/admin-logs.worker.js');
          const filter={scope:'application',from:new Date(Date.now()-300000).toISOString(),to:new Date(Date.now()+60000).toISOString(),source:'api',module:'',level:'',search:process.argv[1],before:null};
          for(let i=0;i<50;i++){
            const page=await queryLogs(process.env.ASA_APPLICATION_LOG_STORE,filter,100);
            const row=page.items.find(x=>x.message.includes(process.argv[1]));
            if(row){process.stdout.write(row.id);return;}
            await new Promise(resolve=>setTimeout(resolve,100));
          }
          throw new Error('native evidence missing');
        })().catch(()=>process.exit(1))"""
        native_id = install.compose('exec', '-T', 'api', 'node', '-e', native_script, marker, capture=True)
        require(len(native_id) == 64, 'NATIVE_LOG_SMOKE', 'API-owned diagnostic evidence missing without host collection.')
        install.compose('up', '-d', '--no-deps', '--force-recreate', '--no-build', 'api')
        install.wait_ready(release['revision'], release['schema'])
        reopened_id = install.compose('exec', '-T', 'api', 'node', '-e', native_script, marker, capture=True)
        require(reopened_id == native_id, 'NATIVE_LOG_SMOKE', 'API diagnostic evidence did not survive container restart.')
        print('NATIVE_LOG_SMOKE PASS: API request persisted and hash-verified before OS runner start; same evidence survives API recreation')
        # Test actual systemd registration, process identity and non-1000 host
        # reader group before the later intentional restored-test DB override.
        run(collector_cli + ['reconcile', '--root', str(root), '--profile', 'dev'])
        verify_effective_exec({'mode': 'system', 'name': 'asa-log-collector-asa-lab-ci-delivery.service', 'root': str(root)}, sys.executable)
        # Read-only typed-property proof on the actually registered owned unit;
        # no foreign service or extra registration is used by this fixture.
        verify_effective_empty({'mode': 'system', 'name': 'asa-log-collector-asa-lab-ci-delivery.service'})
        reader_probe(install)
        deadline = time.monotonic() + 240
        while True:
            health_path = root / '.asa/diagnostics/store/collector-health.json'
            catalog_path = root / '.asa/diagnostics/store/catalog.json'
            if health_path.exists() and catalog_path.exists():
                health = json.loads(health_path.read_text()); catalog = json.loads(catalog_path.read_text())
                if health.get('state') == 'ok' and catalog.get('segments'): break
            require(time.monotonic() < deadline, 'COLLECTOR_SMOKE', 'Collector did not finish a cycle in the disposable runner.')
            time.sleep(1)
        installed_process = json.loads((root / '.asa/diagnostics/store/collector-process.json').read_text())
        require(installed_process['project'] == install.project and installed_process['root'] == str(root), 'COLLECTOR_SMOKE', 'Running collector belongs to another installation.')
        require(any(s['source'] == 'linux:journal' and s['state'] in ('ok', 'pending', 'unavailable') for s in catalog['sources']),
                'COLLECTOR_SMOKE', 'Linux journal access was not honestly classified.')
        read_catalog = install.compose('exec', '-T', 'api', 'node', '-e',
            "const c=JSON.parse(require('node:fs').readFileSync('/var/lib/asa-logs/catalog.json','utf8'));process.stdout.write(String(c.version))", capture=True)
        require(read_catalog == '1', 'COLLECTOR_SMOKE', 'The restricted API cannot read the actual catalog.')
        # An unchanged reconcile must preserve process identity and existing history.
        nonce = installed_process['nonce']; retained = {item['file']: item['sha256'] for item in catalog['segments']}
        run(collector_cli + ['reconcile', '--root', str(root), '--profile', 'dev'])
        observed = json.loads((root / '.asa/diagnostics/store/collector-process.json').read_text())
        require(observed['nonce'] == nonce, 'COLLECTOR_SMOKE', 'Idempotent reconcile restarted the healthy owned runner.')
        require(all((root / '.asa/diagnostics/store' / file).exists() for file in retained), 'COLLECTOR_SMOKE', 'Reconcile removed retained history.')
        print('COLLECTOR_SMOKE PASS: actual typed systemd executable/argv, process, scoped cycle, Linux access classification, supplemental reader GID, actual API catalog open, idempotent reconcile')
        # Real object-storage write through the S3 client, not a fake volume file.
        install.compose("run", "--rm", "--no-deps", "--entrypoint", "/bin/sh", "minio-init", "-eu", "-c",
                        'mc alias set local http://minio:9000 "$ASA_OBJECT_STORAGE_ACCESS_KEY" "$ASA_OBJECT_STORAGE_SECRET_KEY"; printf "synthetic-project-media" | mc pipe "local/$ASA_OBJECT_STORAGE_BUCKET/delivery-fixture.txt"')
        backup = export_backup(install)
        manifest = verify_backup(backup)
        require(any(name.startswith("objects/") for name in manifest["files"]), "SMOKE", "Object storage was not exported.")
        # Delete the synthetic object through S3, then recover it from the actual
        # exported bytes into the same disposable CI MinIO volume.
        mc_prefix = 'mc alias set local http://minio:9000 "$ASA_OBJECT_STORAGE_ACCESS_KEY" "$ASA_OBJECT_STORAGE_SECRET_KEY" >/dev/null; '
        install.compose("run", "--rm", "--no-deps", "--entrypoint", "/bin/sh", "minio-init", "-eu", "-c",
                        mc_prefix + 'mc rm "local/$ASA_OBJECT_STORAGE_BUCKET/delivery-fixture.txt"')
        install.compose("stop", "minio")
        archive = root / "restore-objects.tar"
        def owner(member):
            member.uid = member.gid = 1000
            member.uname = member.gname = ""
            return member
        with tarfile.open(archive, "w") as output:
            output.add(backup / "objects", arcname=".", filter=owner)
        records = install.identity()
        with archive.open("rb") as input_stream:
            result = subprocess.run(["docker", "cp", "-a", "-", f"{records['minio']['id']}:/data"], stdin=input_stream)
        require(result.returncode == 0, "SMOKE", "Object restore failed.")
        # Container start is asynchronous; mc alias set probes the endpoint.
        # Wait for the service healthcheck before verifying restored objects.
        install.compose("up", "-d", "--no-build", "--wait", "--wait-timeout", "120", "minio")
        install.compose("run", "--rm", "--no-deps", "--entrypoint", "/bin/sh", "minio-init", "-eu", "-c",
                        mc_prefix + 'mc ready local; test "$(mc cat "local/$ASA_OBJECT_STORAGE_BUCKET/delivery-fixture.txt")" = synthetic-project-media')
        restore_check(install, backup, "asalab_delivery_restore_test")
        # Point only this disposable CI API at the restored database. This verifies
        # auth under the application's real restricted database role, not the admin.
        install.process_env["APP_DATABASE_URL"] = install.env["APP_DATABASE_URL"].rsplit("/", 1)[0] + "/asalab_delivery_restore_test"
        install.compose("up", "-d", "--no-build", "--no-deps", "api")
        install.wait_ready(release["revision"], release["schema"])
        body = json.dumps({"workspace": install.env["ASA_SEED_WORKSPACE"], "email": install.env["ASA_SEED_TEACHER_EMAIL"], "password": install.env["ASA_SEED_TEACHER_PASSWORD"]}).encode()
        request = urllib.request.Request("http://127.0.0.1:4610/api/auth/login", data=body,
                                         headers={"Content-Type": "application/json", "Origin": "http://127.0.0.1:4610"})
        with urllib.request.urlopen(request, timeout=15) as response:
            require(response.status in (200, 201), "SMOKE", "Login against the restored database failed.")
        # Prove provenance through the real pinned Caddy/API images, not a mock
        # parser. Only this disposable installation's ingress policy is changed.
        def login_provenance(port, forwarded, expected):
            def latest():
                return install.compose('exec', '-T', 'postgres', 'psql', '-U', install.env['POSTGRES_USER'],
                    '-d', 'asalab_delivery_restore_test', '-At', '-c',
                    "SELECT id::text || '|' || COALESCE(host(ip_address),'unknown') || '|' || network_kind FROM product_analytics_events WHERE event_type='auth.login' ORDER BY occurred_at DESC,id DESC LIMIT 1", capture=True)
            previous = latest()
            request = urllib.request.Request(f'http://127.0.0.1:{port}/api/auth/login', data=body,
                headers={'Content-Type': 'application/json', 'Origin': 'http://127.0.0.1:4610',
                         'X-Forwarded-For': forwarded, 'CF-Connecting-IP': '192.0.2.99'})
            with urllib.request.urlopen(request, timeout=15) as response:
                require(response.status in (200, 201), 'CLIENT_PROVENANCE', 'Synthetic login failed.')
                response.read()
            for _ in range(15):
                observed = latest()
                if observed != previous:
                    break
                time.sleep(0.2)
            require(observed != previous and observed.split('|', 1)[-1] == expected,
                    'CLIENT_PROVENANCE', 'Stored visitor provenance differs from the validated ingress chain.')

        # No trusted public ingress by default: forged headers must not turn a
        # Docker gateway into a visitor, nor inject an arbitrary external IP.
        login_provenance(4610, '198.51.100.23', 'unknown|proxy')
        # records was fully attested before the intentional restored-test DB
        # override. Web was not recreated; a fresh identity() here must reject
        # that API/migration target mismatch, as it would in production.
        web = records['web']['id']
        network = install.project + '_application'
        metadata = json.loads(run(['docker', 'inspect', web], capture=True))[0]['NetworkSettings']['Networks']
        gateway = metadata[network]['Gateway']
        require(bool(gateway), 'CLIENT_PROVENANCE', 'Disposable ingress gateway is missing.')
        panel_web = install.project + '-panel-proof-' + uuid.uuid4().hex[:8]
        # The dev profile keeps its original ports. Run the same Web image
        # with the production listener mapping in this disposable fixture.
        try:
            install.compose('run', '-T', '-d', '--no-deps', '--name', panel_web,
                            '-p', '127.0.0.1:14615:8081', '-e', 'ASA_PANEL_INGRESS_PEER=' + gateway, 'web')
            for _ in range(50):
                try:
                    with urllib.request.urlopen('http://127.0.0.1:14615/health/live', timeout=3) as response:
                        if response.status == 200:
                            break
                except OSError:
                    time.sleep(.2)
            else:
                raise RuntimeError('The disposable 1Panel listener did not become ready.')
            login_provenance(4610, '192.0.2.200, 198.51.100.23', 'unknown|proxy')
            login_provenance(14615, '192.0.2.200, 198.51.100.23', '198.51.100.23|public')
            login_provenance(14615, '192.0.2.200, 192.168.20.7', '192.168.20.7|local_network')
        finally:
            owned = run(['docker', 'ps', '-aq', '--filter', 'name=^/' + panel_web + '$',
                         '--filter', 'label=com.docker.compose.project=' + install.project], capture=True)
            if owned:
                run(['docker', 'rm', '-f', owned], capture=True)
        print('CLIENT_PROVENANCE PASS: the direct port rejects spoofing while the private 1Panel port resolves the rightmost public or LAN visitor')
        with urllib.request.urlopen("http://127.0.0.1:4610/runtime-config.js") as response:
            require(b"http://127.0.0.1:4610" in response.read(), "SMOKE", "ASA origin configuration is missing.")
        with urllib.request.urlopen("http://127.0.0.1:4610/internal/blocks/") as response:
            require(b'./vendor/scratch/scratch-gui-standalone.js' in response.read(), "SMOKE", "Embedded editor route is missing.")
            require(response.headers.get("X-Frame-Options") != "DENY", "SMOKE", "Embedded editor framing is denied.")
        alias = http.client.HTTPConnection("127.0.0.1", 4610, timeout=10)
        try:
            alias.request("GET", "/internal/blocks/?asaStatus=parent", headers={"Host": "www.asa-lab.ru"})
            response = alias.getresponse()
            require(response.status == 308 and response.getheader("Location") ==
                    "https://asa-lab.ru/internal/blocks/?asaStatus=parent", "SMOKE", "Public alias must preserve the canonical editor entry.")
            response.read()
        finally:
            alias.close()
        with urllib.request.urlopen("http://localhost:4613/") as response:
            require(b'content="http://127.0.0.1:4610"' in response.read(), "SMOKE", "Scratch parent configuration is missing.")
        # Exercise the real shipped Caddy configuration, including paths that
        # never reach API diagnostics. Prove that query/headers/body stay private.
        canary = 'private-access-log-canary-984271'
        for path in ('/assets/missing-diagnostics-fixture.js', '/api/diagnostics/not-found'):
            request = urllib.request.Request('http://127.0.0.1:4610' + path + '?token=' + canary,
                data=canary.encode() if path.startswith('/api/') else None,
                headers={'Authorization':'Bearer '+canary, 'Cookie':'session='+canary, 'Content-Type':'text/plain',
                         'Origin':'http://127.0.0.1:4610'})
            try:
                with urllib.request.urlopen(request, timeout=15) as response: response.read()
            except urllib.error.HTTPError as failure:
                require(failure.code == 404, 'ACCESS_LOG', 'Expected a synthetic missing resource.')
                failure.close()
        invitation = '/api/classroom-teacher-invitations/' + canary
        try:
            with urllib.request.urlopen('http://127.0.0.1:4610' + invitation, timeout=15) as response: response.read()
        except urllib.error.HTTPError as failure:
            require(failure.code in (400, 401, 403, 404), 'ACCESS_LOG', 'Expected an invalid synthetic invitation.')
            failure.close()
        # A failed upstream uses the separate runtime error logger. Exercise it
        # in this disposable stack as well as the access logger's 404 path.
        install.compose('stop', 'api')
        try:
            for path in ('/api/diagnostics/offline', invitation):
                request = urllib.request.Request('http://127.0.0.1:4610' + path + '?token=' + canary,
                    headers={'Authorization':'Bearer '+canary, 'Cookie':'session='+canary})
                try:
                    with urllib.request.urlopen(request, timeout=15) as response: response.read()
                except urllib.error.HTTPError as failure:
                    require(failure.code == 502, 'ACCESS_LOG', 'Expected a synthetic upstream outage.')
                    failure.close()
        finally:
            install.compose('up', '-d', '--no-build', 'api')
            install.wait_ready(release['revision'], release['schema'])
        access = []
        for attempt in range(10):
            raw = install.compose('logs', '--no-color', '--no-log-prefix', 'web', capture=True)
            require(canary not in raw, 'ACCESS_LOG_PRIVACY', 'A private request value entered the web log.')
            access = []
            for line in raw.splitlines():
                try: item = json.loads(line)
                except ValueError: continue
                if item.get('kind') == 'http_response': access.append(item)
            if all(any(e.get('path') == path for e in access) for path in ('/assets/missing-diagnostics-fixture.js', '/api/diagnostics/not-found')): break
            time.sleep(0.2)
        for path in ('/assets/missing-diagnostics-fixture.js', '/api/diagnostics/not-found'):
            matches = [e for e in access if e.get('path') == path]
            require(matches and matches[-1].get('status') == 404 and matches[-1].get('revision') == release['revision'], 'ACCESS_LOG', 'Web access evidence is missing or has the wrong identity.')
            require(matches[-1].get('method') == ('POST' if path.startswith('/api/') else 'GET'), 'ACCESS_LOG', 'Web request method evidence is missing.')
            require('request' not in matches[-1] and 'resp_headers' not in matches[-1], 'ACCESS_LOG_PRIVACY', 'Private header containers were retained.')
            if path.startswith('/api/'):
                require(bool(matches[-1].get('requestId')), 'ACCESS_LOG', 'API response correlation is missing from the web log.')
        require(any(e.get('path') == '/api/classroom-teacher-invitations/[redacted]' for e in access), 'ACCESS_LOG_PRIVACY', 'Invitation path redaction is missing.')
        require(any(e.get('path') == '/api/classroom-teacher-invitations/[redacted]' and e.get('status') == 502 for e in access), 'ACCESS_LOG_PRIVACY', 'Invitation outage path redaction is missing.')
        require(any(e.get('path') == '/api/diagnostics/offline' and e.get('status') == 502 for e in access), 'ACCESS_LOG', 'Upstream outage evidence is missing.')
        require(any(e.get('path') == '/internal/blocks/' and e.get('status') == 200 for e in access), 'ACCESS_LOG', 'The original embedded editor path was lost after rewriting.')
        print("PORTABLE_SMOKE PASS: prebuilt boot, complete backup, ACL/RLS restore, restricted-role login, origins, private web access logs")
    finally:
        primary_error = sys.exc_info()[1]
        def check_tools_owner():
            # Root helper imports must not leave a root-owned __pycache__ that
            # prevents the ordinary runner from removing its own temp tree.
            for path in [root / 'tools', *(root / 'tools').rglob('*')]:
                require(path.lstat().st_uid == os.getuid(), 'COLLECTOR_CLEANUP_OWNERSHIP',
                        f'Collector CI tool path has a foreign owner: {path.relative_to(root)}')
            print('COLLECTOR_CLEANUP PASS: copied tools/cache remain owned by the disposable runner')
        finish_cleanup([
            lambda: cleanup_collector(root, operator, sys.executable),
            check_tools_owner,
            # Only this explicitly disposable CI project. No host/developer volumes.
            lambda: install.compose('down', '--volumes'),
        ], primary_error)
