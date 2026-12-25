import cohere from '@/assets/model-logos/cohere.png'
import gemma from '@/assets/model-logos/gemma.png'
import ifm from '@/assets/model-logos/ifm.png'
import liquid from '@/assets/model-logos/liquid.png'
import meta from '@/assets/model-logos/meta.png'
import mistral from '@/assets/model-logos/mistral.png'
import nanbeige from '@/assets/model-logos/nanbeige.png'
import nvidia from '@/assets/model-logos/nvidia.png'
import openbmb from '@/assets/model-logos/openbmb.png'
import qwen from '@/assets/model-logos/qwen.png'
import thinkingMachines from '@/assets/model-logos/thinking-machines.png'

/**
 * Étape 617 (Léo, capture d'une autre application : « ça serait pas mal comme ça, avec les icônes des modèles ») : qui a
 * créé chaque modèle, avec son logo — livré avec Jaris (96 px), rien n'est téléchargé pendant l'usage. Logos de Lobe
 * Icons (licence MIT), ou l'image de l'organisation sur Hugging Face quand il n'y est pas ; ils restent la propriété de
 * leurs marques. Des imports écrits un par un : les tests de l'écran construisent avec esbuild. test-model-makers.mjs
 * vérifie que chaque modèle du catalogue a le sien.
 */
/** Qui a créé un modèle, avec son logo. `tile` : logo carré déjà sur son propre fond (icône d'application). */
export interface ModelMaker {
  id: string
  family: string
  maker: string
  logo: string
  tile?: boolean
}

const MAKERS: Array<ModelMaker & { match: RegExp }> = [
  { id: 'qwen', family: 'Qwen', maker: 'Alibaba', logo: qwen, match: /qwen/i },
  { id: 'muse', family: 'Muse', maker: 'Meta', logo: meta, match: /^muse|llama/i },
  { id: 'mistral', family: 'Mistral', maker: 'Mistral AI', logo: mistral, match: /mistral|ministral|devstral/i },
  { id: 'nanbeige', family: 'Nanbeige', maker: 'Nanbeige Lab', logo: nanbeige, tile: true, match: /nanbeige/i },
  { id: 'k2', family: 'K2 Horizon', maker: 'IFM', logo: ifm, tile: true, match: /K2-Horizon/i },
  { id: 'gemma', family: 'Gemma', maker: 'Google', logo: gemma, match: /gemma/i },
  { id: 'nemotron', family: 'Nemotron', maker: 'NVIDIA', logo: nvidia, match: /nemotron/i },
  { id: 'minicpm', family: 'MiniCPM', maker: 'OpenBMB', logo: openbmb, tile: true, match: /minicpm/i },
  { id: 'inkling', family: 'Inkling', maker: 'Thinking Machines', logo: thinkingMachines, tile: true, match: /inkling/i },
  { id: 'lfm', family: 'LFM', maker: 'Liquid AI', logo: liquid, tile: true, match: /^lfm/i },
  { id: 'north', family: 'North', maker: 'Cohere', logo: cohere, match: /north-mini|command/i }
]

export function modelMaker(model: string): ModelMaker | null {
  return MAKERS.find((maker) => maker.match.test(model)) ?? null
}
