export const loadState = () => {
  try {
    const serializedState = localStorage.getItem('state')
    if (serializedState === null) {
      localStorage.setItem('studio-appearance-v1', '1')
      return undefined
    }
    const state = JSON.parse(serializedState)
    if (!localStorage.getItem('studio-appearance-v1')) {
      state.theme = 'StudioTheme'
      localStorage.setItem('state', JSON.stringify(state))
      localStorage.setItem('studio-appearance-v1', '1')
    }
    return state
  } catch (err) {
    return undefined
  }
}

export const saveState = (state) => {
  try {
    const serializedState = JSON.stringify(state)
    localStorage.setItem('state', serializedState)
  } catch (err) {
    // Ignore write errors
  }
}
