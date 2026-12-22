import {
 GraphQLResolveInfo, Kind, SelectionSetNode
} from 'graphql'

/**
 * selectionSets de los campos `name` (por nombre, no alias) de un selectionSet,
 * expandiendo fragments inline y con nombre.
 */
export const collectFieldNodes = (
  selectionSet: SelectionSetNode | undefined,
  info: GraphQLResolveInfo,
  name: string
): SelectionSetNode[] => {
  const found: SelectionSetNode[] = []

  for (const selection of selectionSet?.selections ?? []) {
    if (selection.kind === Kind.FIELD) {
      if (selection.name.value === name) found.push(selection.selectionSet ?? { kind: Kind.SELECTION_SET, selections: [] })
    } else if (selection.kind === Kind.INLINE_FRAGMENT) {
      found.push(...collectFieldNodes(selection.selectionSet, info, name))
    } else {
      found.push(...collectFieldNodes(info.fragments?.[selection.name.value]?.selectionSet, info, name))
    }
  }

  return found
}
