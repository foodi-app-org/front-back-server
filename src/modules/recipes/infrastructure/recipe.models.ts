import { DataTypes, Model } from 'sequelize'

import connect from '@shared/infrastructure/db/sequelize/sequelize.connect'

const sequelize = connect()

/** Versión de receta de un plato. Solo una activa por plato; las anteriores quedan para trazabilidad. */
export class SequelizeRecipeModel extends Model {}
export const recipeColumns = {
  id: { type: DataTypes.STRING(36), primaryKey: true, allowNull: false },
  idStore: { type: DataTypes.STRING(36), allowNull: false },
  productId: { type: DataTypes.STRING(36), allowNull: false },
  version: { type: DataTypes.INTEGER, allowNull: false },
  active: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
  createdBy: { type: DataTypes.STRING(36), allowNull: false },
  createdAt: { type: DataTypes.DATE, allowNull: false }
}
SequelizeRecipeModel.init(recipeColumns, { sequelize, modelName: 'product_recipes', tableName: 'product_recipes', freezeTableName: true, timestamps: true, updatedAt: false })

/** Insumo de una versión (inmutable). `qty` entero en la unidad del insumo. */
export class SequelizeRecipeLineModel extends Model {}
export const recipeLineColumns = {
  id: { type: DataTypes.STRING(36), primaryKey: true, allowNull: false },
  recipeId: { type: DataTypes.STRING(36), allowNull: false },
  ingredientId: { type: DataTypes.STRING(36), allowNull: false },
  qty: { type: DataTypes.INTEGER, allowNull: false }
}
SequelizeRecipeLineModel.init(recipeLineColumns, { sequelize, modelName: 'product_recipe_lines', tableName: 'product_recipe_lines', freezeTableName: true, timestamps: false })
