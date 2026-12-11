export const searchDepths = [
  {
    id: 'fast',
    label: 'Быстрый',
    candidates: 72,
    audio: 24,
    results: 12,
    description: 'Небольшая выборка для первого знакомства.',
  },
  {
    id: 'balanced',
    label: 'Обычный',
    candidates: 200,
    audio: 64,
    results: 24,
    description: 'Больше кандидатов и сравнений звучания.',
  },
  {
    id: 'deep',
    label: 'Глубокий',
    candidates: 400,
    audio: 120,
    results: 36,
    description: 'Самая широкая выборка; требует больше вычислений.',
  },
]

export const defaultSearchOptions = {
  excludeKnown: true,
  excludeSeen: true,
  diversity: 'balanced',
}

const modelChoices = [
  ['hybrid', 'Вместе', 'Рекомендуется: звучание и характер музыки вместе'],
  ['mert', 'Звучание', 'Ритм, мелодия и инструменты'],
  ['clap', 'Характер', 'Общее настроение и характер музыки'],
  ['music-clap', 'CLAP', 'Поиск с музыкальной моделью CLAP'],
  ['muq', 'MuQ', 'Сравнение музыкальных особенностей'],
]

export const workerModels = (status) => status?.worker?.models || {}

export function availableModels(status, mode) {
  const models = workerModels(status)
  return modelChoices.filter(([id]) => {
    if (mode === 'text' && ['mert', 'hybrid'].includes(id)) return false
    if (['music-clap', 'muq'].includes(id)) {
      const model = models[id]
      if (!model || model.enabled === false || model.available === false)
        return false
      if (mode === 'text' && model.capabilities?.text !== true) return false
    }
    return true
  })
}

export function selectedModelError(status, selected, mode = 'track') {
  const models = workerModels(status)
  const required = selected === 'hybrid' ? ['clap', 'mert'] : [selected]
  for (const id of required) {
    const model = models[id]
    const label = id === 'music-clap' ? 'CLAP' : id.toUpperCase()
    if (status?.worker?.models && !model)
      return `Модель ${label} недоступна. Выберите другой способ сравнения.`
    if (model?.capabilities?.[mode === 'text' ? 'text' : 'audio'] === false)
      return `Модель ${label} не поддерживает этот способ поиска.`
    if (
      model &&
      (['error', 'unavailable', 'disabled'].includes(model.state) ||
        model.enabled === false ||
        model.available === false)
    )
      return (
        (typeof model.error === 'string' && model.error) ||
        model.message ||
        `Модель ${label} недоступна. Выберите другой способ сравнения.`
      ).replace(/music-clap/gi, 'CLAP')
  }
  return ''
}
