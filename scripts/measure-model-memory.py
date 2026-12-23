"""Mémoire réelle d'un modèle chargé par Ollama, avec un contexte de 16 384 — SANS télécharger ses poids (étape 471).

Ollama 0.40 fait tourner chaque modèle avec llama.cpp (`llama-server`). Avant de lire les poids, llama.cpp calcule son
plan de mémoire (« memory breakdown » : poids, contexte, calcul ; plus le lecteur d'images et le modèle brouillon). Ce
plan ne dépend que de l'EN-TÊTE de chaque fichier GGUF. Le script recrée donc chaque fichier en « creux » (fichier
épars : son vrai en-tête, puis des zéros jusqu'à sa vraie taille, sans place prise sur le disque), lance llama-server
avec EXACTEMENT les options d'Ollama (relevées dans son journal), lit le plan, puis l'arrête avant le chargement.

Vérifié le 11/11/2026 : sur K2 Horizon 0.9B, qwen3.5:0.8b et Qwen3.5-0.8B corrigé, le plan est identique au MiB près à
celui d'un vrai chargement par Ollama. La « taille » d'`ollama ps` ne convient pas : elle oublie le lecteur d'images et
le modèle brouillon (0,94 Go annoncés pour qwen3.5:0.8b, 2,6 Go réels).

Mesure faite sur processeur : sur une carte graphique, la place des calculs peut différer légèrement. Ling-3.0-tiny
(architecture bailingmoe3) fait planter llama.cpp sans carte graphique : son chiffre est calculé à part (voir
hardwareScan.ts, MODEL_MEMORY_16K_GB).

Usage :
    python scripts/measure-model-memory.py <dossier lib/ollama d'Ollama Linux 0.40.16> <modèle> [<modèle>...]
    python scripts/measure-model-memory.py <dossier> --contexts [--json fichier.json] <modèle> [<modèle>...]
`--contexts` (étape 609) : la mémoire à CHAQUE taille de contexte que Jaris peut ouvrir, jusqu'au maximum du modèle
(shared/contextMemory.ts en vient). L'en-tête n'est téléchargé qu'une fois par modèle.
Ollama Linux : l'archive officielle ollama-linux-amd64.tar.zst (sha256 vérifié), sans les bibliothèques GPU.
"""
import json
import os
import re
import resource
import struct
import subprocess
import sys
import tempfile
import time

CONTEXT = 16384
# Les paliers de Jaris (AUTO_CONTEXT_STEPS, ollama.ts).
CONTEXTS = [16384, 32768, 65536, 131072, 262144, 524288, 1048576]
ACCEPT = 'application/vnd.docker.distribution.manifest.v2+json'


def manifest_url(model):
    if model.startswith('hf.co/'):
        repo, _, tag = model[len('hf.co/'):].partition(':')
        return f'https://huggingface.co/v2/{repo}/manifests/{tag or "latest"}'
    name, _, tag = model.partition(':')
    if '/' not in name:
        name = 'library/' + name
    return f'https://registry.ollama.ai/v2/{name}/manifests/{tag or "latest"}'


def curl(*args):
    return subprocess.run(['curl', '-sSL', '--max-time', '300', *args], capture_output=True, check=True).stdout


def header(url):
    """Les octets de l'en-tête GGUF, jusqu'au début des données des tenseurs (lus par morceaux de 16 Mo)."""
    buf = b''
    pos = 0

    def read(n):
        nonlocal buf, pos
        while len(buf) < pos + n:
            chunk = b''
            for attempt in range(4):  # une réponse vide passagère (Hugging Face) ne perd pas le modèle
                chunk = curl('-r', f'{len(buf)}-{len(buf) + 16 * 1024 * 1024 - 1}', url)
                if chunk:
                    break
                time.sleep(2 * (attempt + 1))
            if not chunk:
                raise EOFError(url)
            buf += chunk
        pos += n
        return buf[pos - n:pos]

    def u32():
        return struct.unpack('<I', read(4))[0]

    def u64():
        return struct.unpack('<Q', read(8))[0]

    sizes = {0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8}
    alignment = 32
    assert read(4) == b'GGUF', url
    u32()
    n_tensors, n_kv = u64(), u64()
    for _ in range(n_kv):
        key = read(u64())
        kind = u32()
        if key == b'general.alignment':
            alignment = u32()
        elif kind == 8:
            read(u64())
        elif kind == 9:
            item, count = u32(), u64()
            if item == 8:
                for _ in range(count):
                    read(u64())
            else:
                read(sizes[item] * count)
        else:
            read(sizes[kind])
    for _ in range(n_tensors):
        read(u64())
        read(8 * u32())
        u32()
        u64()
    read((alignment - pos % alignment) % alignment)
    return buf[:pos]


def hollow_copy(directory, url, digest, size):
    path = os.path.join(directory, digest.replace(':', '-'))
    with open(path, 'wb') as f:
        f.write(header(url))
        f.truncate(size)
    return path


def metadata(path):
    """Les informations de l'en-tête GGUF (nombres, textes, listes courtes)."""
    with open(path, 'rb') as f:
        data = f.read(64 * 1024 * 1024)
    formats = {0: 'B', 1: 'b', 2: 'H', 3: 'h', 4: 'I', 5: 'i', 6: 'f', 7: '?', 10: 'Q', 11: 'q', 12: 'd'}
    pos = 24

    def number(fmt):
        nonlocal pos
        value = struct.unpack_from('<' + fmt, data, pos)[0]
        pos += struct.calcsize('<' + fmt)
        return value

    def text():
        nonlocal pos
        size = number('Q')
        pos += size
        return data[pos - size:pos].decode('utf-8', 'replace')

    out = {}
    for _ in range(struct.unpack_from('<Q', data, 16)[0]):
        key = text()
        kind = number('I')
        if kind == 9:
            item, count = number('I'), number('Q')
            values = [text() if item == 8 else number(formats[item]) for _ in range(count)] if item == 8 or count < 1000 else None
            if values is None:
                pos += struct.calcsize('<' + formats[item]) * count
            out[key] = values if values is not None and count < 1000 else None
        else:
            out[key] = text() if kind == 8 else number(formats[kind])
    return out


def field(meta, name):
    """`<architecture>.<name>`, quelle que soit l'architecture."""
    return meta.get(f"{meta['general.architecture']}.{name}")


def draft_gb(path, context):
    """Le modèle brouillon : depuis Ollama 0.40.25, llama.cpp n'affiche plus son plan. Poids + mémoire du contexte de ses
    couches entières (une couche à fenêtre glissante ne grandit pas), 2 octets par valeur. Vérifié sur gemma4:e4b : 64 Mio
    pour 16 384, comme son vrai chargement."""
    meta = metadata(path)
    layers, heads = field(meta, 'block_count'), field(meta, 'attention.head_count_kv')
    pattern = field(meta, 'attention.sliding_window_pattern') or [False] * layers
    per_layer = heads if isinstance(heads, list) else [heads] * layers
    size = field(meta, 'attention.key_length') + field(meta, 'attention.value_length')
    cache = sum(h for h, sliding in zip(per_layer, pattern) if not sliding) * size * 2 * context
    return (os.path.getsize(path) + cache) / 1e9


def hollow_files(directory, model):
    """Le modèle, son lecteur d'images et son brouillon, recréés en creux."""
    url = manifest_url(model)
    layers = json.loads(curl('-H', f'Accept: {ACCEPT}', url))['layers']
    blobs = url.replace('/manifests/', '/blobs/').rsplit('/', 1)[0]
    files = {}
    for kind in ('model', 'projector', 'draft'):
        layer = next((l for l in layers if l['mediaType'].endswith('.' + kind)), None)
        if layer:
            files[kind] = hollow_copy(directory, f"{blobs}/{layer['digest']}", layer['digest'], layer['size'])
    return files


def plan_of(lib_dir, model, files, context):
    """(mémoire du plan en Go, dont le contexte en Go)."""
    # Les options d'Ollama 0.40.16 (journal du serveur, « starting llama-server »).
    args = [os.path.join(lib_dir, 'llama-server'), '--model', files['model'], '--port', '0', '--host', '127.0.0.1', '--no-webui',
            '--offline', '-c', str(context), '-np', '1', '--log-verbosity', '4', '--no-log-prefix', '--no-log-timestamps']
    if 'projector' in files:
        args += ['--mmproj', files['projector']]
    if 'draft' in files:
        args += ['--spec-type', 'draft-mtp', '--spec-draft-n-max', '2', '--spec-draft-backend-sampling', '--spec-draft-model', files['draft']]
    args += ['--load-mode', 'none', '--flash-attn', 'auto', '-b', '1024', '-ub', '1024', '--context-shift', '--keep', '4']

    def limit():
        # Le vrai chargement ne doit jamais avoir lieu : mémoire virtuelle bridée, arrêt dès le plan lu.
        resource.setrlimit(resource.RLIMIT_AS, (10 * 1024 ** 3, 10 * 1024 ** 3))

    proc = subprocess.Popen(args, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding='utf-8', errors='replace',
                            env={**os.environ, 'LD_LIBRARY_PATH': lib_dir}, preexec_fn=limit)
    tables, contexts, mmproj, table = [], [], 0.0, None
    deadline = time.time() + 300
    for line in proc.stdout:
        if 'memory breakdown [MiB]' in line:
            table = []
            tables.append(table)
            continue
        row = re.search(r'\|\s+- (\S+)\s+\|.*?(\d+) =\s+(\d+) \+\s+(\d+) \+\s+(\d+)', line)
        if table is not None and row:
            table.append(int(row.group(2)))
            if len(tables) == 1:
                contexts.append(int(row.group(4)))
        else:
            table = None
        found = re.search(r'worst-case memory usage of mmproj is ([\d.]+) MiB', line)
        if found:
            mmproj = float(found.group(1))
        # Le plan est lu : on s'arrête AVANT le chargement (le brouillon n'a plus de plan à lui, voir draft_gb).
        if ('load_tensors' in line and tables) or time.time() > deadline:
            break
    proc.kill()
    proc.wait()
    if not tables:
        raise RuntimeError(f'{model} : aucun plan de mémoire lu (llama.cpp a peut-être planté)')
    drafted = draft_gb(files['draft'], context) if 'draft' in files else 0
    return (sum(sum(t) for t in tables[:1]) + mmproj) * 1024 ** 2 / 1e9 + drafted, sum(contexts) * 1024 ** 2 / 1e9


def memory_plan(lib_dir, model):
    with tempfile.TemporaryDirectory() as directory:
        return plan_of(lib_dir, model, hollow_files(directory, model), CONTEXT)[0]


def context_plans(lib_dir, model):
    """{contexte: Go} pour chaque palier que le modèle accepte, son maximum compris (128 000 et 500 000 ne sont pas des paliers).

    Et un point de reprise (étape 610) : la part du contexte qui ne grandit pas avec lui (fenêtre glissante, mémoire
    récurrente). llama.cpp en garde plusieurs en RAM, hors du plan : CHECKPOINT_GB, shared/contextMemory.ts."""
    with tempfile.TemporaryDirectory() as directory:
        files = hollow_files(directory, model)
        longest = field(metadata(files['model']), 'context_length')
        steps = [c for c in CONTEXTS if c < longest] + [min(longest, CONTEXTS[-1])]
        plans = {c: plan_of(lib_dir, model, files, c) for c in steps}
        checkpoint = max(0, 2 * plans[16384][1] - plans[32768][1]) if 32768 in plans else 0
        return {c: round(gb, 2) for c, (gb, _) in plans.items()}, checkpoint


if __name__ == '__main__':
    names = sys.argv[2:]
    every = '--contexts' in names
    out = names[names.index('--json') + 1] if '--json' in names else None
    names = [n for n in names if n not in ('--contexts', '--json', out)]
    results = {}
    for name in names:
        try:
            if every:
                results[name], checkpoint = context_plans(sys.argv[1], name)
                print(f'{name} : ' + ' · '.join(f'{c // 1024}k {gb:.1f}' for c, gb in results[name].items()) + f' · point de reprise {checkpoint:.2f}', flush=True)
            else:
                print(f'{name} : {memory_plan(sys.argv[1], name):.2f} Go', flush=True)
        except Exception as err:  # noqa: BLE001 — un modèle en échec n'arrête pas les autres
            print(f'{name} : ÉCHEC ({err})', flush=True)
        if out:
            with open(out, 'w', encoding='utf-8') as f:
                json.dump(results, f, ensure_ascii=False, indent=1)
