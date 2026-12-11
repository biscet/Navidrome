import React, { useMemo, useEffect } from 'react'
import PropTypes from 'prop-types'
import { useDispatch, useSelector } from 'react-redux'
import { setOmittedFields, setToggleableFields } from '../actions'

// TODO Refactor
export const useSelectedFields = ({
  resource,
  preferenceKey = resource,
  columns,
  omittedColumns = [],
  defaultOff = [],
}) => {
  const dispatch = useDispatch()
  const resourceFields = useSelector(
    (state) => state.settings.toggleableFields,
  )?.[preferenceKey]
  const omittedFields = useSelector((state) => state.settings.omittedFields)?.[
    preferenceKey
  ]

  useEffect(() => {
    if (
      !resourceFields ||
      Object.keys(resourceFields).length !== Object.keys(columns).length ||
      !Object.keys(columns).every((c) => c in resourceFields)
    ) {
      const obj = {}
      for (const key of Object.keys(columns)) {
        obj[key] = resourceFields?.[key] ?? !defaultOff.includes(key)
      }
      dispatch(setToggleableFields({ [preferenceKey]: obj }))
    }
    if (!omittedFields) {
      dispatch(setOmittedFields({ [preferenceKey]: omittedColumns }))
    }
  }, [
    columns,
    defaultOff,
    dispatch,
    omittedColumns,
    omittedFields,
    preferenceKey,
    resourceFields,
  ])

  useEffect(() => {
    if (resourceFields) {
      const omitted = [...omittedColumns]
      for (const [key, val] of Object.entries(columns)) {
        if (!val) omitted.push(key)
      }
      if (JSON.stringify(omittedFields) !== JSON.stringify(omitted))
        dispatch(setOmittedFields({ [preferenceKey]: omitted }))
    }
  }, [
    resourceFields,
    columns,
    dispatch,
    omittedColumns,
    omittedFields,
    preferenceKey,
  ])

  return useMemo(
    () =>
      React.Children.toArray(
        Object.entries(columns)
          .filter(
            ([key, component]) =>
              component && (resourceFields?.[key] ?? !defaultOff.includes(key)),
          )
          .map(([, component]) => component),
      ),
    [columns, resourceFields, defaultOff],
  )
}

useSelectedFields.propTypes = {
  resource: PropTypes.string,
  columns: PropTypes.object,
  omittedColumns: PropTypes.arrayOf(PropTypes.string),
  defaultOff: PropTypes.arrayOf(PropTypes.string),
}

export const useSetToggleableFields = (
  resource,
  toggleableColumns,
  defaultOff = [],
) => {
  const current = useSelector((state) => state.settings.toggleableFields)?.album
  const dispatch = useDispatch()
  useEffect(() => {
    if (!current) {
      dispatch(
        setToggleableFields({
          [resource]: toggleableColumns.reduce((acc, cur) => {
            return {
              ...acc,
              ...{ [cur]: true },
            }
          }, {}),
        }),
      )
      dispatch(setOmittedFields({ [resource]: defaultOff }))
    }
  }, [resource, toggleableColumns, dispatch, current, defaultOff])
}

useSetToggleableFields.propTypes = {
  resource: PropTypes.string,
  toggleableColumns: PropTypes.arrayOf(PropTypes.string),
  defaultOff: PropTypes.arrayOf(PropTypes.string),
}
