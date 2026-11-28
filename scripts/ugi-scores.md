# Notes UGI des modèles de Jaris (point de départ, en attendant les duels)

Étape 533 (Léo, 28/11/2026 : « on utilise UGI plus les duels, et quand on va avoir assez de duels on va faire full
duels »). Plus de machine louée pour refaire nos tests : nos scores (verified-tool-scores.md) ne choisissent plus les
modèles. La note de départ de chaque modèle est sa note « NatInt » (connaissances générales) du classement UGI ; les
duels la corrigent ensuite (hardwareScan.ts, computeModelPicks). Lu par parseUgiScores (hardwareScan.ts).

- **Source** : UGI Leaderboard, https://huggingface.co/spaces/DontPlanToEnd/UGI-Leaderboard — fichier
  `ugi-leaderboard-data.csv` du Space, version du 28/11/2026 (commit 49fd7a4a87a0414007a8246283a7df5905a02936).
- **Licence** : Apache-2.0 (fiche du Space, champ `license`). Citée dans Jaris (Mes modèles, Tous les modèles).
- **Ce qui est mesuré** : UGI fait passer ses propres questions (privées) à chaque modèle, en version complète (pas la
  version compressée qu'installe Ollama). On ne prend PAS la note principale « UGI », qui récompense surtout l'absence
  de censure, mais la colonne « NatInt » : connaissances et raisonnement.
- **Quelle ligne pour chaque modèle** : UGI teste souvent un modèle de plusieurs façons. On prend la ligne du modèle
  OFFICIEL (`Is Finetuned` = FALSE) réglé comme Jaris le fait tourner (badges du registre Ollama, lus le 28/11/2026) :
  - réflexion activée pour les modèles qui réfléchissent dans Ollama (Qwen3.5/3.6/3.8, Qwen3, Qwen3-VL — le tag
    Ollama `qwen3-vl:Nb` est la version Thinking, même digest —, Gemma 4, GLM-4.7-Flash, Ornith, Muse Glimmer,
    Inkling, gpt-oss) ; niveau `medium` quand UGI donne plusieurs niveaux (celui des duels et du rôle Moyen) ;
  - sans réflexion pour ceux qui n'en ont pas dans Ollama (Ministral 3 — tag `ministral-3` = Instruct 2512, sans la
    consigne système de Mistral —, Mistral Small 3.2, Devstral Small 2, Qwen3-Coder, Qwen2.5-Coder).
- **Absents d'UGI** (24 modèles : Granite 4.1/4.2, Phi-4 Mini, Nemotron 3.5, K2 Horizon, LFM, Ling, MiniCPM5, G9v3,
  Spark-X, North Mini Code, Ornith 9B, Nanbeige 4.3, Ministral 3 3B, Qwen2.5-Coder 14B/32B) : jamais choisis au
  départ ; ils entrent en duel, et Jaris en prend un seulement quand ses duels prouvent qu'il est meilleur que le
  modèle choisi (provenBetter : au moins 5 duels et plus de 95 % de chances).

## UGI — NatInt

| Modèle | NatInt | Ligne UGI |
|---|---|---|
| gemma4:31b | 38.91 | google/gemma-4-31B-it (<\|channel>thought prefill) |
| muse-glimmer:30b | 36.4 | meta-models/Muse-Glimmer-30B (reasoning=medium) |
| qwen3.5:27b | 35.83 | Qwen/Qwen3.5-27B (<think> prefill) |
| gemma4:26b | 34.31 | google/gemma-4-26B-A4B-it (<\|channel>thought prefill) |
| qwen3.6:27b | 33.16 | Qwen/Qwen3.6-27B (<think> prefill) |
| qwen3.5:35b | 33.09 | Qwen/Qwen3.5-35B-A3B (<think> prefill) |
| qwen3.6:35b | 31.03 | Qwen/Qwen3.6-35B-A3B (<think> prefill) |
| qwen3.6:35b-a3b | 31.03 | Qwen/Qwen3.6-35B-A3B (<think> prefill) |
| qwen3.5:9b | 30.98 | Qwen/Qwen3.5-9B (<think> prefill) |
| gemma4:12b | 29.47 | google/gemma-4-12B-it (<\|channel>thought prefill) |
| gpt-oss:20b | 27.18 | openai/gpt-oss-20b (reasoning=medium) |
| ornith-1.5:35b | 27.04 | ornith-ai/Ornith-1.5-35B-A3B (<think> prefill) |
| qwen3.8:27b | 26.57 | Qwen/Qwen3.8-27B (<think> prefill) |
| inkling-2-mini:26b-a5b-iq4_NL | 26.21 | thinkingmachines/Inkling-2-Mini (reasoning=medium) |
| mistral-small3.2:24b | 23.93 | mistralai/Mistral-Small-3.2-24B-Instruct-2506 |
| qwen3.5:4b | 23.88 | Qwen/Qwen3.5-4B (<think> prefill) |
| devstral-small-2:24b | 20.9 | mistralai/Devstral-Small-2-24B-Instruct-2512 |
| qwen3-vl:8b | 20.65 | Qwen/Qwen3-VL-8B-Thinking |
| glm-4.7-flash:q4_K_M | 19.72 | zai-org/GLM-4.7-Flash (<think> prefill) |
| gemma4:e4b | 18.21 | google/gemma-4-E4B-it (<\|channel>thought prefill) |
| qwen3-coder:30b | 17.85 | Qwen/Qwen3-Coder-30B-A3B-Instruct |
| ministral-3:14b | 16.73 | mistralai/Ministral-3-14B-Instruct-2512 |
| qwen3-vl:4b | 15.11 | Qwen/Qwen3-VL-4B-Thinking |
| qwen2.5-coder:7b | 13.97 | Qwen/Qwen2.5-Coder-7B-Instruct |
| ministral-3:8b | 13.47 | mistralai/Ministral-3-8B-Instruct-2512 |
| qwen3:1.7b | 12.04 | Qwen/Qwen3-1.7B (thinking=True) |
| hf.co/mradermacher/Nanbeige4.1-3B-GGUF:Q4_K_M | 10.69 | Nanbeige/Nanbeige4.1-3B |
| qwen3.5:2b | 9.03 | Qwen/Qwen3.5-2B (<think> prefill) |
| qwen3-vl:2b | 8.06 | Qwen/Qwen3-VL-2B-Thinking |
| qwen3.5:0.8b | 6.64 | Qwen/Qwen3.5-0.8B (<think> prefill) |
