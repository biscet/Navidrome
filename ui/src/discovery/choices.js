export const genres = [
  ['techno', 'Техно'],
  ['ambient', 'Эмбиент'],
  ['house', 'Хаус'],
  ['jazz', 'Джаз'],
  ['rock', 'Рок'],
  ['metal', 'Метал'],
  ['electronic', 'Электроника'],
  ['classical', 'Классика'],
  ['piano', 'Фортепианная музыка'],
  ['drone', 'Дроун'],
  ['dub', 'Даб'],
  ['hip-hop', 'Хип-хоп'],
  ['funk', 'Фанк'],
  ['soul', 'Соул'],
  ['pop', 'Поп'],
  ['folk', 'Фолк'],
  ['trance', 'Транс'],
  ['downtempo', 'Даунтемпо'],
  ['experimental', 'Экспериментальная'],
  ['acoustic', 'Акустическая'],
  ['breakbeat', 'Брейкбит'],
]

export const soundChoices = [
  {
    id: 'mood',
    label: 'Настроение',
    empty: 'Любое',
    options: [
      ['dark', 'Мрачное'],
      ['atmospheric', 'Атмосферное'],
      ['dreamy', 'Мечтательное'],
      ['warm', 'Тёплое'],
      ['energetic', 'Энергичное'],
      ['melancholic', 'Меланхоличное'],
      ['calm', 'Спокойное'],
      ['aggressive', 'Агрессивное'],
    ],
  },
  {
    id: 'tempo',
    label: 'Темп',
    empty: 'Любой',
    options: [
      ['slow', 'Медленный'],
      ['moderate', 'Умеренный'],
      ['fast', 'Быстрый'],
    ],
  },
  {
    id: 'instrument',
    label: 'Инструменты',
    empty: 'Любые',
    options: [
      ['synths', 'Синтезаторы'],
      ['piano', 'Фортепиано'],
      ['guitar', 'Гитара'],
      ['strings', 'Струнные'],
      ['drums', 'Ударные'],
    ],
  },
  {
    id: 'vocals',
    label: 'Вокал',
    empty: 'Любой',
    options: [
      ['instrumental', 'Без вокала'],
      ['vocals', 'С вокалом'],
    ],
  },
]

export const composeDescription = (
  { genre, mood, tempo, instrument, vocals },
  text,
) => {
  const selected = [genre, mood, tempo, instrument, vocals].some(Boolean)
  return [
    selected && [mood, genre, 'music'].filter(Boolean).join(' '),
    tempo && `${tempo} tempo`,
    instrument && `with ${instrument}`,
    vocals === 'instrumental'
      ? 'instrumental, no vocals'
      : vocals === 'vocals'
        ? 'with vocals'
        : '',
    text.trim(),
  ]
    .filter(Boolean)
    .join(', ')
}

export const selectionSummary = ({ genre, ...choices }) =>
  [
    genres.find(([value]) => value === genre)?.[1],
    ...soundChoices.map(
      ({ id, options }) =>
        options.find(([value]) => value === choices[id])?.[1],
    ),
  ]
    .filter(Boolean)
    .join(' · ')
