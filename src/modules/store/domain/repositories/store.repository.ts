import { Store } from '../entities/store.entity'

/**
 * Interface for Store repository access.
 */
export interface StoreRepository {
  /**
   * Creates a new store in the data source.
   * @param store - Store entity to be created.
   * @returns The created Store or null if failed.
   */
  create(store: Store): Promise<Store | null>;

  /**
   * Finds a store by its email.
   * @param email - Email of the store.
   * @returns Store if found, otherwise null.
   */
  findByEmail(email: string): Promise<Store | null>;

  /**
   * Finds a store by its unique identifier.
   * @param id - id of the store.
   * @returns Store if found, otherwise null.
   */
  findById(id: string): Promise<Store | null>;

  /**
   * Finds a store by its user id.
   * @param id - User id of the store.
   * @returns Store if found, otherwise null.
   */
  findByUserId(id: string): Promise<Store | null>;

  /**
   * Updates the scheduleOpenAll flag of a store.
   * @param id - UUID of the store.
   * @param openAll - Boolean flag (true = always open, false = normal schedule).
   * @returns Updated Store or null if not found.
   */
  updateScheduleOpenAll(id: string, openAll: boolean): Promise<Store | null>;

  /**
   * Updates the delivery time (in minutes) of a store.
   * @param id - UUID of the store.
   * @param minutes - Delivery time in minutes.
   * @returns Updated Store or null if not found.
   */
  updateDeliveryTime(id: string, minutes: number): Promise<Store | null>;

  /**
   * Updates the daily sales goal of a store.
   * @param id - UUID of the store.
   * @param dailyGoal - Daily goal amount.
   * @returns Updated Store or null if not found.
   */
  updateDailyGoal(id: string, dailyGoal: number): Promise<Store | null>;


  update(id: string, updateData: Partial<Store>): Promise<Store | null>;

  /**
   * Permanently deletes a store (tenant) and all of its data.
   *
   * This drops the tenant PostgreSQL schema (all tables + records) and removes
   * the store row and its associated user from the public schema, so the
   * commerce can be registered again from scratch.
   *
   * @param idStore - UUID of the store/tenant to delete.
   * @returns The number of public rows removed (stores + users).
   */
  /** D6: `schemaDropPending` = la tienda se borró pero el DROP del schema quedó registrado como pendiente. */
  deleteStoreCompletely(idStore: string): Promise<{ storesDeleted: number; usersDeleted: number; schemaDropPending?: boolean }>;
  // /**
  //  * Retrieves all stores.
  //  * @returns Array of Store entities.
  //  */
  // getAll(): Promise<Store[]>;

  // /**
  //  * Updates store data by id.
  //  * @param idStore - UUID of the store to update.
  //  * @param updateData - Partial store data to update.
  //  * @returns Updated Store or null if not found.
  //  */
  // updateById(idStore: string, updateData: Partial<Store>): Promise<Store | null>;

  // /**
  //  * Deletes a store by its id.
  //  * @param idStore - UUID of the store to delete.
  //  * @returns True if deleted, false otherwise.
  //  */
  // deleteById(idStore: string): Promise<boolean>;

  // /**
  //  * Checks if a store with the given email exists.
  //  * @param email - Store email to check.
  //  * @returns True if exists, false otherwise.
  //  */
  // existsByEmail(email: string): Promise<boolean>;
}
