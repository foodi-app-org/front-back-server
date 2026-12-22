import { GraphQLResolveInfo, GraphQLScalarType, GraphQLScalarTypeConfig } from 'graphql';
export type Maybe<T> = T | null;
export type InputMaybe<T> = Maybe<T>;
export type Exact<T extends { [key: string]: unknown }> = { [K in keyof T]: T[K] };
export type MakeOptional<T, K extends keyof T> = Omit<T, K> & { [SubKey in K]?: Maybe<T[SubKey]> };
export type MakeMaybe<T, K extends keyof T> = Omit<T, K> & { [SubKey in K]: Maybe<T[SubKey]> };
export type MakeEmpty<T extends { [key: string]: unknown }, K extends keyof T> = { [_ in K]?: never };
export type Incremental<T> = T | { [P in keyof T]?: P extends ' $fragmentName' | '__typename' ? T[P] : never };
export type RequireFields<T, K extends keyof T> = Omit<T, K> & { [P in K]-?: NonNullable<T[P]> };
/** All built-in and custom scalars, mapped to their actual values */
export type Scalars = {
  ID: { input: string; output: string; }
  String: { input: string; output: string; }
  Boolean: { input: boolean; output: boolean; }
  Int: { input: number; output: number; }
  Float: { input: number; output: number; }
  DateTime: { input: any; output: any; }
  JSON: { input: any; output: any; }
  Money: { input: any; output: any; }
  Upload: { input: any; output: any; }
};

export type AcceptInvitationResponse = {
  __typename?: 'AcceptInvitationResponse';
  email: Scalars['String']['output'];
  idStore: Scalars['ID']['output'];
  storeName: Scalars['String']['output'];
  success: Scalars['Boolean']['output'];
};

export type AccessRole = {
  __typename?: 'AccessRole';
  idRole?: Maybe<Scalars['ID']['output']>;
  name: Scalars['String']['output'];
};

export type AccountingAccount = {
  __typename?: 'AccountingAccount';
  active: Scalars['Boolean']['output'];
  code: Scalars['String']['output'];
  /** Business concepts posted to this account (e.g. COLLECTION_CASH). */
  concepts: Array<Scalars['String']['output']>;
  id: Scalars['ID']['output'];
  name: Scalars['String']['output'];
  /** DEBIT | CREDIT: the side on which the account grows. */
  normalSide: Scalars['String']['output'];
  systemKey?: Maybe<Scalars['String']['output']>;
  /** ASSET | LIABILITY | EQUITY | INCOME | COST | EXPENSE */
  type: Scalars['String']['output'];
};

export type AddOrderNotePayload = {
  __typename?: 'AddOrderNotePayload';
  code?: Maybe<Scalars['String']['output']>;
  message?: Maybe<Scalars['String']['output']>;
  note?: Maybe<OrderNote>;
  success: Scalars['Boolean']['output'];
};

export type AddTableSessionItemsInput = {
  expectedVersion?: InputMaybe<Scalars['Int']['input']>;
  items: Array<TableSessionItemInput>;
  requestKey?: InputMaybe<Scalars['String']['input']>;
  sessionId: Scalars['ID']['input'];
};

export type AdjustInventoryStockInput = {
  reason: Scalars['String']['input'];
  /** New physical quantity (lower than the current one). */
  targetStock: Scalars['Int']['input'];
  unitId: Scalars['ID']['input'];
  /** PRODUCT or EXTRA. */
  unitType: Scalars['String']['input'];
};

export type AdjustInventoryStockResult = {
  __typename?: 'AdjustInventoryStockResult';
  available?: Maybe<Scalars['Int']['output']>;
  code?: Maybe<Scalars['String']['output']>;
  details?: Maybe<Scalars['JSON']['output']>;
  message: Scalars['String']['output'];
  previous?: Maybe<Scalars['Int']['output']>;
  reserved?: Maybe<Scalars['Int']['output']>;
  shortage?: Maybe<Scalars['Int']['output']>;
  stock?: Maybe<Scalars['Int']['output']>;
  success: Scalars['Boolean']['output'];
  unitId?: Maybe<Scalars['ID']['output']>;
  unitType?: Maybe<Scalars['String']['output']>;
};

export type AppConfiguration = {
  __typename?: 'AppConfiguration';
  componentName: Scalars['String']['output'];
  createdAt?: Maybe<Scalars['String']['output']>;
  createdBy?: Maybe<Scalars['String']['output']>;
  description?: Maybe<Scalars['String']['output']>;
  id: Scalars['ID']['output'];
  key: Scalars['String']['output'];
  scope: ConfigurationScope;
  updatedAt?: Maybe<Scalars['String']['output']>;
  updatedBy?: Maybe<Scalars['String']['output']>;
  value?: Maybe<Scalars['JSON']['output']>;
  version: Scalars['Int']['output'];
};

export type ApproveCashCloseInput = {
  confirmSelfApproval?: InputMaybe<Scalars['Boolean']['input']>;
  reason: Scalars['String']['input'];
  sessionId: Scalars['ID']['input'];
  version: Scalars['Int']['input'];
};

export type Area = {
  __typename?: 'Area';
  aDatCre?: Maybe<Scalars['DateTime']['output']>;
  aDatMod?: Maybe<Scalars['DateTime']['output']>;
  aId: Scalars['ID']['output'];
  aName: Scalars['String']['output'];
  aState?: Maybe<Scalars['Int']['output']>;
  pId: Scalars['ID']['output'];
};

export type AssignTableSessionInput = {
  /** User id of the new handler (active member of the store). */
  assignee: Scalars['ID']['input'];
  expectedVersion?: InputMaybe<Scalars['Int']['input']>;
  requestKey?: InputMaybe<Scalars['String']['input']>;
  sessionId: Scalars['ID']['input'];
};

/** Response for user login */
export type AuthPayload = {
  __typename?: 'AuthPayload';
  admin?: Maybe<Scalars['Boolean']['output']>;
  /**
   * Machine-readable outcome code (stable across locales). Lets clients branch on
   * the result without matching the localized `message` text. e.g.
   * STORE_CREATED, STORE_ALREADY_EXISTS, USER_NOT_FOUND, STORE_REGISTER_ERROR.
   */
  code?: Maybe<Scalars['String']['output']>;
  /** D6: con code STORE_LEGAL_SAVE_FAILED, estado de la compensación del alta: ROLLED_BACK | FAILED. */
  compensation?: Maybe<Scalars['String']['output']>;
  idStore?: Maybe<Scalars['String']['output']>;
  isVerifyEmail?: Maybe<Scalars['Boolean']['output']>;
  message?: Maybe<Scalars['String']['output']>;
  newRefreshToken?: Maybe<Scalars['String']['output']>;
  refreshToken?: Maybe<Scalars['String']['output']>;
  storeUserId?: Maybe<Scalars['ID']['output']>;
  success?: Maybe<Scalars['Boolean']['output']>;
  token?: Maybe<Scalars['String']['output']>;
  user?: Maybe<User>;
  userId?: Maybe<Scalars['ID']['output']>;
};

export type AvailableProduct = {
  __typename?: 'AvailableProduct';
  availableProductId?: Maybe<Scalars['ID']['output']>;
  createdAt?: Maybe<Scalars['DateTime']['output']>;
  dayAvailable?: Maybe<Scalars['Int']['output']>;
  endDate?: Maybe<Scalars['String']['output']>;
  idStore?: Maybe<Scalars['ID']['output']>;
  pId?: Maybe<Scalars['ID']['output']>;
  startDate?: Maybe<Scalars['String']['output']>;
  state?: Maybe<Scalars['Int']['output']>;
  updatedAt?: Maybe<Scalars['DateTime']['output']>;
};

/** Current relationship of the actor with the store. REVOKED = removed; SUSPENDED = access paused. */
export enum BoardActorEmployment {
  Active = 'ACTIVE',
  Invited = 'INVITED',
  Revoked = 'REVOKED',
  Suspended = 'SUSPENDED'
}

export type CancelSaleRefundInput = {
  idempotencyKey: Scalars['String']['input'];
  reason: Scalars['String']['input'];
  refundId: Scalars['ID']['input'];
};

export type CancelTableSessionInput = {
  expectedVersion?: InputMaybe<Scalars['Int']['input']>;
  reason?: InputMaybe<Scalars['String']['input']>;
  requestKey?: InputMaybe<Scalars['String']['input']>;
  sessionId: Scalars['ID']['input'];
};

export type CancelUnpaidOrderInput = {
  idempotencyKey: Scalars['String']['input'];
  reason: Scalars['String']['input'];
  saleReference: Scalars['String']['input'];
};

export type CashCountHistoryView = {
  __typename?: 'CashCountHistoryView';
  attemptNumber: Scalars['Int']['output'];
  countedAt: Scalars['String']['output'];
  countedBy: Scalars['ID']['output'];
  countedMinor: Scalars['String']['output'];
  expectedMinor?: Maybe<Scalars['String']['output']>;
  id: Scalars['ID']['output'];
  notes?: Maybe<Scalars['String']['output']>;
  phase: Scalars['String']['output'];
  selected: Scalars['Boolean']['output'];
  superseded: Scalars['Boolean']['output'];
  varianceMinor?: Maybe<Scalars['String']['output']>;
};

export enum CashCountPhase {
  Closing = 'CLOSING',
  Intermediate = 'INTERMEDIATE'
}

export type CashCountView = {
  __typename?: 'CashCountView';
  asOfSequence: Scalars['Int']['output'];
  attemptNumber: Scalars['Int']['output'];
  countedAt: Scalars['String']['output'];
  countedBy: Scalars['ID']['output'];
  countedMinor: Scalars['String']['output'];
  expectedMinor?: Maybe<Scalars['String']['output']>;
  id: Scalars['ID']['output'];
  phase: Scalars['String']['output'];
  sessionId: Scalars['ID']['output'];
  varianceMinor?: Maybe<Scalars['String']['output']>;
};

export type CashDenominationInput = {
  denominationMinor: Scalars['String']['input'];
  quantity: Scalars['Int']['input'];
};

export type CashManagementContext = {
  __typename?: 'CashManagementContext';
  actorId?: Maybe<Scalars['ID']['output']>;
  allowSelfApproval: Scalars['Boolean']['output'];
  canApprove: Scalars['Boolean']['output'];
  canAudit: Scalars['Boolean']['output'];
  canClose: Scalars['Boolean']['output'];
  canCollect: Scalars['Boolean']['output'];
  canManage: Scalars['Boolean']['output'];
  canMove: Scalars['Boolean']['output'];
  canOpen: Scalars['Boolean']['output'];
  canRead: Scalars['Boolean']['output'];
  enabled: Scalars['Boolean']['output'];
  /** SUPERADMIN (dueño): exento de las reglas de segunda persona. */
  isSuperAdmin: Scalars['Boolean']['output'];
  storeId: Scalars['ID']['output'];
};

export enum CashManualMovementType {
  CashDrop = 'CASH_DROP',
  Expense = 'EXPENSE',
  ManualIn = 'MANUAL_IN',
  ManualOut = 'MANUAL_OUT',
  SupplierPayment = 'SUPPLIER_PAYMENT',
  TipPayout = 'TIP_PAYOUT'
}

export type CashMovementGroup = {
  __typename?: 'CashMovementGroup';
  amountMinor: Scalars['String']['output'];
  type: Scalars['String']['output'];
};

export type CashMovementView = {
  __typename?: 'CashMovementView';
  /** R7.02: OPERATING_EXPENSES | SUPPLIER_ADVANCES en pagos a proveedor. */
  accountingConcept?: Maybe<Scalars['String']['output']>;
  actorId: Scalars['ID']['output'];
  amountMinor: Scalars['String']['output'];
  createdAt: Scalars['String']['output'];
  direction: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  originalMovementId?: Maybe<Scalars['ID']['output']>;
  paymentId?: Maybe<Scalars['ID']['output']>;
  reason: Scalars['String']['output'];
  reference?: Maybe<Scalars['String']['output']>;
  sequence: Scalars['Int']['output'];
  sessionId: Scalars['ID']['output'];
  type: Scalars['String']['output'];
};

export enum CashOpeningSource {
  OtherDocumented = 'OTHER_DOCUMENTED',
  PreviousSession = 'PREVIOUS_SESSION',
  Treasury = 'TREASURY'
}

export type CashPaymentGroup = {
  __typename?: 'CashPaymentGroup';
  appliedMinor: Scalars['String']['output'];
  count: Scalars['Int']['output'];
  kind: Scalars['String']['output'];
  settledMinor: Scalars['String']['output'];
};

export type CashPaymentMethodView = {
  __typename?: 'CashPaymentMethodView';
  description?: Maybe<Scalars['String']['output']>;
  financialKind: FinancialPaymentKind;
  name: Scalars['String']['output'];
  payId: Scalars['ID']['output'];
  state: Scalars['String']['output'];
};

export enum CashRegisterAvailability {
  Available = 'AVAILABLE',
  Occupied = 'OCCUPIED',
  OwnShift = 'OWN_SHIFT'
}

export type CashRegisterInput = {
  active: Scalars['Boolean']['input'];
  blindCountRequired: Scalars['Boolean']['input'];
  closingTolerance: Scalars['String']['input'];
  code: Scalars['String']['input'];
  defaultFloat: Scalars['String']['input'];
  expectedRevision?: InputMaybe<Scalars['Int']['input']>;
  id?: InputMaybe<Scalars['ID']['input']>;
  minimumFloat: Scalars['String']['input'];
  name: Scalars['String']['input'];
};

export type CashRegisterView = {
  __typename?: 'CashRegisterView';
  active: Scalars['Boolean']['output'];
  availability?: Maybe<CashRegisterAvailability>;
  blindCountRequired: Scalars['Boolean']['output'];
  closingToleranceMinor: Scalars['String']['output'];
  code: Scalars['String']['output'];
  currency: Scalars['String']['output'];
  defaultFloatMinor: Scalars['String']['output'];
  deviceId?: Maybe<Scalars['ID']['output']>;
  id: Scalars['ID']['output'];
  minimumFloatMinor: Scalars['String']['output'];
  name: Scalars['String']['output'];
  policyVersion: Scalars['Int']['output'];
  revision: Scalars['Int']['output'];
};

export type CashSchemaStatus = {
  __typename?: 'CashSchemaStatus';
  dialect: Scalars['String']['output'];
  incompatibleColumns: Array<Scalars['String']['output']>;
  missingColumns: Array<Scalars['String']['output']>;
  missingConstraints: Array<Scalars['String']['output']>;
  missingIndexes: Array<Scalars['String']['output']>;
  missingTables: Array<Scalars['String']['output']>;
  ready: Scalars['Boolean']['output'];
  schema: Scalars['String']['output'];
};

/**
 * Política de medios de pago habilitados
 * para una sesión de caja.
 */
export type CashSessionPaymentPolicy = {
  __typename?: 'CashSessionPaymentPolicy';
  configured: Scalars['Boolean']['output'];
  methodIds: Array<Scalars['ID']['output']>;
  sessionId: Scalars['ID']['output'];
};

export type CashSessionReconciliation = {
  __typename?: 'CashSessionReconciliation';
  byPayment: Array<CashPaymentGroup>;
  byType: Array<CashMovementGroup>;
  confirmedPayments: Scalars['Int']['output'];
  counts: Array<CashCountView>;
  countsHistory: Array<CashCountHistoryView>;
  issues: Array<Scalars['String']['output']>;
  movementCount: Scalars['Int']['output'];
  paymentPostingVerification: Scalars['String']['output'];
  physicalRetainedMinor?: Maybe<Scalars['String']['output']>;
  projectionDriftMinor: Scalars['String']['output'];
  reconstructedMinor: Scalars['String']['output'];
  /** Redondeo de efectivo neto del turno: absorbido en cobros (negativo) menos lo revertido en devoluciones. Igual al movimiento de la cuenta 5395. */
  roundingMinor: Scalars['String']['output'];
  session: CashSessionView;
};

export type CashSessionView = {
  __typename?: 'CashSessionView';
  approvedBy?: Maybe<Scalars['ID']['output']>;
  blindCountRequired: Scalars['Boolean']['output'];
  businessDate: Scalars['String']['output'];
  closedAt?: Maybe<Scalars['String']['output']>;
  closedBy?: Maybe<Scalars['ID']['output']>;
  closingCountId?: Maybe<Scalars['ID']['output']>;
  closingDestination?: Maybe<Scalars['String']['output']>;
  countAtCloseMinor?: Maybe<Scalars['String']['output']>;
  currency: Scalars['String']['output'];
  expectedAtCountMinor?: Maybe<Scalars['String']['output']>;
  expectedBalanceMinor?: Maybe<Scalars['String']['output']>;
  id: Scalars['ID']['output'];
  movementSequence: Scalars['Int']['output'];
  openedAt: Scalars['String']['output'];
  openedBy: Scalars['ID']['output'];
  openingMinor?: Maybe<Scalars['String']['output']>;
  openingSource: Scalars['String']['output'];
  openingVarianceMinor?: Maybe<Scalars['String']['output']>;
  previousSessionId?: Maybe<Scalars['ID']['output']>;
  reason?: Maybe<Scalars['String']['output']>;
  registerId: Scalars['ID']['output'];
  retainedMinor?: Maybe<Scalars['String']['output']>;
  roundingRule: Scalars['String']['output'];
  roundingUnitMinor: Scalars['String']['output'];
  status: Scalars['String']['output'];
  transferredMinor?: Maybe<Scalars['String']['output']>;
  varianceMinor?: Maybe<Scalars['String']['output']>;
  version: Scalars['Int']['output'];
};

export type CashUnlinkedSale = {
  __typename?: 'CashUnlinkedSale';
  createdAt: Scalars['String']['output'];
  financialKind?: Maybe<Scalars['String']['output']>;
  payableMinor?: Maybe<Scalars['String']['output']>;
  paymentName?: Maybe<Scalars['String']['output']>;
  reference: Scalars['String']['output'];
  saleId: Scalars['ID']['output'];
};

export type CashUnlinkedSales = {
  __typename?: 'CashUnlinkedSales';
  candidates: Array<CashUnlinkedSale>;
  count: Scalars['Int']['output'];
  from: Scalars['String']['output'];
  knownPayableMinor: Scalars['String']['output'];
  sessionId: Scalars['ID']['output'];
  to: Scalars['String']['output'];
  unknownAmountCount: Scalars['Int']['output'];
};

export type CatStore = {
  __typename?: 'CatStore';
  cName?: Maybe<Scalars['String']['output']>;
  cPathImage?: Maybe<Scalars['String']['output']>;
  cState?: Maybe<Scalars['Int']['output']>;
  catStore?: Maybe<Scalars['ID']['output']>;
  createdAt?: Maybe<Scalars['DateTime']['output']>;
  csDescription?: Maybe<Scalars['String']['output']>;
  getAllStore?: Maybe<Array<Maybe<Store>>>;
  idUser?: Maybe<Scalars['ID']['output']>;
  updatedAt?: Maybe<Scalars['DateTime']['output']>;
};

export type CatalogImage = {
  __typename?: 'CatalogImage';
  entityId: Scalars['ID']['output'];
  entityType: CatalogImageEntity;
  /** Nombre del archivo (servido por /api/images) */
  fileName: Scalars['String']['output'];
  imageId: Scalars['ID']['output'];
  isCover: Scalars['Boolean']['output'];
  position: Scalars['Int']['output'];
};

/** Elemento del catálogo con galería de imágenes */
export enum CatalogImageEntity {
  Category = 'CATEGORY',
  Extra = 'EXTRA',
  Product = 'PRODUCT'
}

export type CatalogImagesResponse = {
  __typename?: 'CatalogImagesResponse';
  /** Solo addCatalogImages: alineado con `images` (posición i = imageId creado para el archivo i, o null si falló). [] en las demás */
  createdImageIds: Array<Maybe<Scalars['ID']['output']>>;
  data: Array<CatalogImage>;
  /** Problemas por archivo al subir varias imágenes */
  errors: Array<Scalars['String']['output']>;
  message: Scalars['String']['output'];
  success: Scalars['Boolean']['output'];
};

export type CategoryPaginationMeta = {
  __typename?: 'CategoryPaginationMeta';
  currentPage: Scalars['Int']['output'];
  mode: Scalars['String']['output'];
  pageSize: Scalars['Int']['output'];
  totalPages: Scalars['Int']['output'];
  totalRecords: Scalars['Int']['output'];
};

export type CategoryProductImage = {
  __typename?: 'CategoryProductImage';
  ProImage: Scalars['String']['output'];
  carProId: Scalars['ID']['output'];
};

export type CategoryProductsPaginatedResult = {
  __typename?: 'CategoryProductsPaginatedResult';
  data: Array<CatProducts>;
  message: Scalars['String']['output'];
  nextCursor?: Maybe<Scalars['String']['output']>;
  pagination: CategoryPaginationMeta;
  success: Scalars['Boolean']['output'];
};

export type City = {
  __typename?: 'City';
  cDatCre?: Maybe<Scalars['DateTime']['output']>;
  cDatMod?: Maybe<Scalars['DateTime']['output']>;
  cName: Scalars['String']['output'];
  cState?: Maybe<Scalars['Int']['output']>;
  ctId: Scalars['ID']['output'];
  dId?: Maybe<Scalars['ID']['output']>;
};

/** Respuesta de mutaciones de cliente con código estable de resultado */
export type ClientMutationResponse = {
  __typename?: 'ClientMutationResponse';
  code?: Maybe<Scalars['String']['output']>;
  data?: Maybe<Clients>;
  message?: Maybe<Scalars['String']['output']>;
  success?: Maybe<Scalars['Boolean']['output']>;
};

/** Conteo de clientes visibles por estado (no incluye eliminados) */
export type ClientStatusCounts = {
  __typename?: 'ClientStatusCounts';
  active?: Maybe<Scalars['Int']['output']>;
  inactive?: Maybe<Scalars['Int']['output']>;
};

export type Clients = {
  __typename?: 'Clients';
  ClientAddress?: Maybe<Scalars['String']['output']>;
  ccClient?: Maybe<Scalars['String']['output']>;
  clState?: Maybe<Scalars['Int']['output']>;
  cliId?: Maybe<Scalars['ID']['output']>;
  clientLastName?: Maybe<Scalars['String']['output']>;
  clientName?: Maybe<Scalars['String']['output']>;
  clientNumber?: Maybe<Scalars['String']['output']>;
  createAt?: Maybe<Scalars['DateTime']['output']>;
  default?: Maybe<Scalars['Boolean']['output']>;
  gender?: Maybe<Scalars['Int']['output']>;
  idStore?: Maybe<Scalars['ID']['output']>;
  idUser?: Maybe<Scalars['ID']['output']>;
  updateAt?: Maybe<Scalars['DateTime']['output']>;
};

export type ConfigurationBulkItemInput = {
  componentName: Scalars['String']['input'];
  description?: InputMaybe<Scalars['String']['input']>;
  key: Scalars['String']['input'];
  scope: ConfigurationScope;
  value: Scalars['JSON']['input'];
};

export type ConfigurationBulkMutationResponse = {
  __typename?: 'ConfigurationBulkMutationResponse';
  data: Array<AppConfiguration>;
  message: Scalars['String']['output'];
  success: Scalars['Boolean']['output'];
};

export type ConfigurationEvent = {
  __typename?: 'ConfigurationEvent';
  actorId?: Maybe<Scalars['String']['output']>;
  componentName: Scalars['String']['output'];
  configurationId?: Maybe<Scalars['ID']['output']>;
  correlationId?: Maybe<Scalars['String']['output']>;
  createdAt?: Maybe<Scalars['String']['output']>;
  eventType: ConfigurationEventType;
  id: Scalars['ID']['output'];
  key: Scalars['String']['output'];
  newValue?: Maybe<Scalars['JSON']['output']>;
  previousValue?: Maybe<Scalars['JSON']['output']>;
  scope: ConfigurationScope;
  source: ConfigurationEventSource;
};

export enum ConfigurationEventSource {
  Import = 'IMPORT',
  Migration = 'MIGRATION',
  System = 'SYSTEM',
  User = 'USER'
}

export enum ConfigurationEventType {
  Created = 'CREATED',
  Deleted = 'DELETED',
  Reset = 'RESET',
  Updated = 'UPDATED'
}

export type ConfigurationMutationResponse = {
  __typename?: 'ConfigurationMutationResponse';
  data?: Maybe<AppConfiguration>;
  message: Scalars['String']['output'];
  success: Scalars['Boolean']['output'];
};

export type ConfigurationResetResponse = {
  __typename?: 'ConfigurationResetResponse';
  message: Scalars['String']['output'];
  success: Scalars['Boolean']['output'];
};

export enum ConfigurationScope {
  App = 'APP',
  Store = 'STORE',
  User = 'USER'
}

export type ConfirmExternalSaleCancellationInput = {
  externalReference?: InputMaybe<Scalars['String']['input']>;
  externallyVerified: Scalars['Boolean']['input'];
  idempotencyKey: Scalars['String']['input'];
  refundId: Scalars['ID']['input'];
};

export type ConfirmExternalSaleRefundInput = {
  externalReference?: InputMaybe<Scalars['String']['input']>;
  externallyVerified: Scalars['Boolean']['input'];
  idempotencyKey: Scalars['String']['input'];
  refundId: Scalars['ID']['input'];
};

export type Country = {
  __typename?: 'Country';
  cCalCod?: Maybe<Scalars['String']['output']>;
  cId: Scalars['ID']['output'];
  cName?: Maybe<Scalars['String']['output']>;
  cState?: Maybe<Scalars['Int']['output']>;
  createdAt?: Maybe<Scalars['DateTime']['output']>;
  updatedAt?: Maybe<Scalars['DateTime']['output']>;
};

export type CreateDeliveryMethodInput = {
  active?: InputMaybe<Scalars['Boolean']['input']>;
  allowFeeOverride: Scalars['Boolean']['input'];
  code: Scalars['String']['input'];
  defaultFee?: InputMaybe<Scalars['String']['input']>;
  mode: DeliveryMode;
  name: Scalars['String']['input'];
};

export type CreateFilterConfigInput = {
  active?: InputMaybe<Scalars['Boolean']['input']>;
  filterTabs: Array<FilterTabInput>;
  idStore?: InputMaybe<Scalars['String']['input']>;
  priority?: InputMaybe<Scalars['Int']['input']>;
};

export type CreateGoalInput = {
  dailyGoal: Scalars['Float']['input'];
  idStore?: InputMaybe<Scalars['ID']['input']>;
};

export type CreatePaymentMethodInput = {
  icon: Scalars['String']['input'];
  mIcon?: InputMaybe<Scalars['Int']['input']>;
  mState?: InputMaybe<Scalars['Int']['input']>;
  name: Scalars['String']['input'];
  payId: Scalars['ID']['input'];
  paymentPriority: Scalars['Int']['input'];
  state: Scalars['String']['input'];
};

/** Response returned after creating a role. */
export type CreateRoleResponse = {
  __typename?: 'CreateRoleResponse';
  data?: Maybe<Roles>;
  errors?: Maybe<Array<Maybe<Errors>>>;
  message?: Maybe<Scalars['String']['output']>;
  success?: Maybe<Scalars['Boolean']['output']>;
};

export type CreateUserInput = {
  email: Scalars['String']['input'];
  name: Scalars['String']['input'];
};

export type DashboardCategorySlice = {
  __typename?: 'DashboardCategorySlice';
  categoryId?: Maybe<Scalars['String']['output']>;
  categoryName: Scalars['String']['output'];
  percentage: Scalars['Float']['output'];
  revenue: Scalars['Float']['output'];
  units: Scalars['Int']['output'];
};

export enum DashboardChartKind {
  Area = 'AREA',
  Bar = 'BAR',
  Line = 'LINE'
}

export type DashboardComponent = {
  __typename?: 'DashboardComponent';
  coordinates?: Maybe<Scalars['JSON']['output']>;
  createAt?: Maybe<Scalars['String']['output']>;
  id?: Maybe<Scalars['ID']['output']>;
  idStore?: Maybe<Scalars['ID']['output']>;
  idUser?: Maybe<Scalars['ID']['output']>;
  title?: Maybe<Scalars['String']['output']>;
  updateAt?: Maybe<Scalars['String']['output']>;
};

export type DashboardComponentInput = {
  coordinates: Scalars['JSON']['input'];
  idStore?: InputMaybe<Scalars['ID']['input']>;
  idUser?: InputMaybe<Scalars['ID']['input']>;
  title?: InputMaybe<Scalars['String']['input']>;
};

export type DashboardComponentUpdateInput = {
  coordinates?: InputMaybe<Scalars['JSON']['input']>;
  id: Scalars['ID']['input'];
  title?: InputMaybe<Scalars['String']['input']>;
};

/**
 * Shared, validated filter input for all commercial dashboard queries.
 * Dates are calendar dates in the business timezone; the server converts them to
 * a half-open UTC interval [startAt, endAt).
 */
export type DashboardFilterInput = {
  /** Pedidos recientes: cursor opaco (nextCursor de la página anterior). Tiene prioridad sobre page. */
  after?: InputMaybe<Scalars['String']['input']>;
  categoryIds?: InputMaybe<Array<InputMaybe<Scalars['String']['input']>>>;
  /** Inclusive start calendar date for custom ranges. */
  from?: InputMaybe<Scalars['String']['input']>;
  /** auto | hour | day | week | month. Solo tendencia; se ignora si excede el rango admitido. */
  granularity?: InputMaybe<Scalars['String']['input']>;
  page?: InputMaybe<Scalars['Int']['input']>;
  pageSize?: InputMaybe<Scalars['Int']['input']>;
  /** day | 15-days | month | custom */
  preset?: InputMaybe<Scalars['String']['input']>;
  productIds?: InputMaybe<Array<InputMaybe<Scalars['String']['input']>>>;
  /** Anchor calendar date (ISO) for day/15-days/month. */
  referenceDate?: InputMaybe<Scalars['String']['input']>;
  search?: InputMaybe<Scalars['String']['input']>;
  /** Allowlisted: createdAt | total (recent orders) | revenue | unitsSold (top products). */
  sortBy?: InputMaybe<Scalars['String']['input']>;
  /** ASC | DESC */
  sortDirection?: InputMaybe<Scalars['String']['input']>;
  /** Pedidos recientes: estados persistidos (order_status_types.state 0–5). Ausente = solo concluidos. */
  statusStates?: InputMaybe<Array<Scalars['Int']['input']>>;
  /** IANA business timezone (defaults to America/Bogota). */
  timezone?: InputMaybe<Scalars['String']['input']>;
  /** Inclusive end calendar date for custom ranges. */
  to?: InputMaybe<Scalars['String']['input']>;
};

export type DashboardKpiMetric = {
  __typename?: 'DashboardKpiMetric';
  percentageChange?: Maybe<Scalars['Float']['output']>;
  previousValue?: Maybe<Scalars['Float']['output']>;
  /** up | down | flat | unknown */
  trend: Scalars['String']['output'];
  value: Scalars['Float']['output'];
};

export type DashboardMetricCoverage = {
  __typename?: 'DashboardMetricCoverage';
  /** importe de venta con costo conocido / importe vendido, 0–100. null en la tendencia (ver notes); en rentabilidad es por producto/categoría completa. */
  amountPct?: Maybe<Scalars['Float']['output']>;
  soldUnits: Scalars['Int']['output'];
  /** ventas (unidades) con costo conocido / vendidas, 0–100 */
  unitsPct?: Maybe<Scalars['Float']['output']>;
  unknownCostUnits: Scalars['Int']['output'];
};

export type DashboardMetricDefinition = {
  __typename?: 'DashboardMetricDefinition';
  /** true si la suma de los intervalos es el total del periodo. */
  additive: Scalars['Boolean']['output'];
  chart: DashboardChartKind;
  description: Scalars['String']['output'];
  group: DashboardMetricGroup;
  /** Identificador estable de la métrica (se valida contra el registro del servidor). */
  id: Scalars['String']['output'];
  label: Scalars['String']['output'];
  /** true si un valor negativo es una mala noticia (se pinta como pérdida) */
  negativeIsBad: Scalars['Boolean']['output'];
  unit: DashboardMetricUnit;
};

export enum DashboardMetricGroup {
  Costs = 'COSTS',
  Losses = 'LOSSES',
  Profitability = 'PROFITABILITY',
  Purchases = 'PURCHASES',
  Sales = 'SALES',
  Taxes = 'TAXES'
}

export type DashboardMetricTotal = {
  __typename?: 'DashboardMetricTotal';
  changeAbs?: Maybe<Scalars['Float']['output']>;
  /** null si el anterior es 0 o no determinable; las métricas en porcentaje no lo llevan (changeAbs va en puntos). */
  changePct?: Maybe<Scalars['Float']['output']>;
  id: Scalars['String']['output'];
  previous?: Maybe<Scalars['Float']['output']>;
  value?: Maybe<Scalars['Float']['output']>;
};

export enum DashboardMetricUnit {
  Count = 'COUNT',
  Money = 'MONEY',
  Percent = 'PERCENT'
}

export type DashboardMetricValue = {
  __typename?: 'DashboardMetricValue';
  id: Scalars['String']['output'];
  /** null = no determinable con los datos disponibles */
  value?: Maybe<Scalars['Float']['output']>;
};

export type DashboardProfitability = {
  __typename?: 'DashboardProfitability';
  coverage?: Maybe<DashboardMetricCoverage>;
  notes: Array<Scalars['String']['output']>;
  rows: Array<DashboardProfitabilityRow>;
  total: Scalars['Int']['output'];
};

export type DashboardProfitabilityRow = {
  __typename?: 'DashboardProfitabilityRow';
  belowCost: Scalars['Boolean']['output'];
  /** Costo de ventas neto (ventas − devoluciones); null si hay unidades sin costo. */
  cost?: Maybe<Scalars['Float']['output']>;
  /** PRODUCT | CATEGORY */
  dimension: Scalars['String']['output'];
  id?: Maybe<Scalars['String']['output']>;
  marginPct?: Maybe<Scalars['Float']['output']>;
  markupPct?: Maybe<Scalars['Float']['output']>;
  name?: Maybe<Scalars['String']['output']>;
  profit?: Maybe<Scalars['Float']['output']>;
  /** participación en la utilidad total, 0–100 */
  profitSharePct?: Maybe<Scalars['Float']['output']>;
  revenueExTax?: Maybe<Scalars['Float']['output']>;
  /** Unidades vendidas menos devueltas en el periodo. */
  units: Scalars['Int']['output'];
  unknownCostUnits: Scalars['Int']['output'];
  /** Veredicto del motor único de rentabilidad: PROFITABLE | LOW_MARGIN | BREAK_EVEN | LOSS | UNKNOWN. */
  verdict: Scalars['String']['output'];
};

export type DashboardRange = {
  __typename?: 'DashboardRange';
  endAt: Scalars['String']['output'];
  startAt: Scalars['String']['output'];
  timezone: Scalars['String']['output'];
};

export type DashboardRecentOrder = {
  __typename?: 'DashboardRecentOrder';
  code: Scalars['String']['output'];
  createdAt: Scalars['String']['output'];
  discountAmount?: Maybe<Scalars['Float']['output']>;
  discountType?: Maybe<Scalars['String']['output']>;
  extraItems: Scalars['Int']['output'];
  netTotal?: Maybe<Scalars['Float']['output']>;
  orderId: Scalars['ID']['output'];
  productSummary: Scalars['String']['output'];
  statusState: Scalars['Int']['output'];
  total: Scalars['Float']['output'];
};

export type DashboardRecentOrdersPage = {
  __typename?: 'DashboardRecentOrdersPage';
  /** Hay al menos una fila más después de esta página (LIMIT pageSize + 1). */
  hasMore: Scalars['Boolean']['output'];
  /** Cursor de la página siguiente; null en la última. */
  nextCursor?: Maybe<Scalars['String']['output']>;
  page: Scalars['Int']['output'];
  pageSize: Scalars['Int']['output'];
  rows: Array<DashboardRecentOrder>;
  /** Ventas que cumplen el filtro; null con búsqueda libre (contarlas recorrería el periodo). */
  total?: Maybe<Scalars['Int']['output']>;
};

export type DashboardSalesByCategory = {
  __typename?: 'DashboardSalesByCategory';
  slices: Array<DashboardCategorySlice>;
  totalRevenue: Scalars['Float']['output'];
};

export type DashboardSalesTrend = {
  __typename?: 'DashboardSalesTrend';
  asOf: Scalars['String']['output'];
  /** Neto de las ventas efectivas del periodo dividido por su cantidad, AL CORTE del periodo (las devoluciones posteriores cuentan en su propio periodo). 0 si no hubo ventas efectivas. */
  averageTicket: Scalars['Float']['output'];
  cancelledOrders: Scalars['Int']['output'];
  /** Cobertura del costo de ventas; null si no se pidió ninguna métrica que use costo. */
  coverage?: Maybe<DashboardMetricCoverage>;
  /** El mismo ticket con las ventas del periodo actualizadas a hoy (descuenta devoluciones confirmadas después del corte). */
  currentNetAverageTicket: Scalars['Float']['output'];
  fullyRefundedOrders: Scalars['Int']['output'];
  /** hour | day | week | month */
  granularity: Scalars['String']['output'];
  /** true mientras el periodo no ha terminado. */
  isPartial: Scalars['Boolean']['output'];
  /** Totales del periodo y del anterior de las métricas pedidas, en el orden pedido. */
  metrics: Array<DashboardMetricTotal>;
  /** Notas en español sobre métricas no calculables (p. ej. costo incompleto). */
  notes: Array<Scalars['String']['output']>;
  partiallyRefundedOrders: Scalars['Int']['output'];
  /** Devoluciones solicitadas sin confirmar: no reducen el neto. */
  pendingRefunds: Scalars['Float']['output'];
  points: Array<DashboardTrendPoint>;
  /** Periodo anterior de igual duración, tal como cerró, alineado por índice con points. */
  previousPoints: Array<DashboardTrendPoint>;
  previousRange: DashboardRange;
  range: DashboardRange;
  totalDelivery: Scalars['Float']['output'];
  totalDiscounts: Scalars['Float']['output'];
  /** Ventas concluidas creadas en el periodo (= suma de points.orders). */
  totalGrossOrders: Scalars['Int']['output'];
  totalGrossRevenue: Scalars['Float']['output'];
  /** Ventas efectivas (concluidas y no devueltas por completo). */
  totalOrders: Scalars['Int']['output'];
  totalRefundCount: Scalars['Int']['output'];
  totalRefunds: Scalars['Float']['output'];
  totalRevenue: Scalars['Float']['output'];
  totalTaxes: Scalars['Float']['output'];
  totalTips: Scalars['Float']['output'];
  totalUnitsSold: Scalars['Int']['output'];
};

export type DashboardSummary = {
  __typename?: 'DashboardSummary';
  activeCustomers: DashboardKpiMetric;
  /** Ticket del periodo AL CORTE: neto de las ventas efectivas del periodo ÷ su cantidad, con las devoluciones confirmadas hasta el fin del periodo (un periodo cerrado no cambia). */
  averageTicket: DashboardKpiMetric;
  /** Ticket neto ACTUALIZADO A HOY de las ventas del periodo: descuenta también las devoluciones confirmadas después del corte. Sin comparación. */
  currentNetAverageTicket: DashboardKpiMetric;
  /** Sales of the period fully refunded. */
  fullyRefundedOrders: DashboardKpiMetric;
  /** Concluded sales created in the period, refunded or not. */
  grossOrders: DashboardKpiMetric;
  /** Ventas concluidas antes de devoluciones. */
  grossRevenue: DashboardKpiMetric;
  /** Effective sales: concluded sales of the period not fully refunded. */
  orders: DashboardKpiMetric;
  ordersSparkline: Array<Scalars['Float']['output']>;
  products: DashboardKpiMetric;
  range: DashboardRange;
  /** Devoluciones completadas de ventas concluidas, por fecha de confirmación. */
  refunds: DashboardKpiMetric;
  /** Ingreso neto: ventas concluidas menos devoluciones confirmadas en el periodo. */
  revenue: DashboardKpiMetric;
  /** Ingreso sin impuestos (ACC-1): ingreso neto (mercancía) menos el impuesto recaudado sobre la mercancía (incluido y excluido) neto de devoluciones. El impuesto del domicilio no se resta: el neto no incluye el domicilio. */
  revenueExcludingTax: DashboardKpiMetric;
  revenueSparkline: Array<Scalars['Float']['output']>;
};

export type DashboardTopProduct = {
  __typename?: 'DashboardTopProduct';
  idProduct?: Maybe<Scalars['ID']['output']>;
  image?: Maybe<Scalars['String']['output']>;
  productName: Scalars['String']['output'];
  revenue: Scalars['Float']['output'];
  unitsSold: Scalars['Int']['output'];
};

/**
 * Punto de la tendencia. Las cifras de venta (grossRevenue, discounts, tips,
 * delivery, orders, unitsSold) pertenecen al intervalo en que se creó la venta;
 * las devoluciones, al intervalo en que se CONFIRMARON. revenue y taxes son el
 * flujo del intervalo y pueden ser negativos.
 */
export type DashboardTrendPoint = {
  __typename?: 'DashboardTrendPoint';
  /** grossRevenue / orders del intervalo. */
  averageTicket: Scalars['Float']['output'];
  bucket: Scalars['String']['output'];
  /** Domicilios cobrados (no forman parte de la mercancía). */
  delivery: Scalars['Float']['output'];
  discounts: Scalars['Float']['output'];
  /** Ventas concluidas después de descuento y antes de devoluciones. */
  grossRevenue: Scalars['Float']['output'];
  /** Solo las métricas pedidas (argumento `metrics`), en el orden pedido. Vacío si no se pidió ninguna; null = no determinable. */
  metrics: Array<DashboardMetricValue>;
  /** Ventas concluidas creadas en el intervalo. */
  orders: Scalars['Int']['output'];
  refundCount: Scalars['Int']['output'];
  /** Devoluciones completadas confirmadas en el intervalo (magnitud positiva). */
  refunds: Scalars['Float']['output'];
  /** Ventas netas: grossRevenue − refunds. */
  revenue: Scalars['Float']['output'];
  /** closed | open | future */
  status: Scalars['String']['output'];
  /** Impuesto recaudado sobre mercancía menos el impuesto devuelto en el intervalo. */
  taxes: Scalars['Float']['output'];
  /** Propinas recaudadas (pasivo con el personal, no ingreso). */
  tips: Scalars['Float']['output'];
  unitsSold: Scalars['Int']['output'];
};

/** Response returned after permanently deleting a store (tenant). */
export type DeleteStorePayload = {
  __typename?: 'DeleteStorePayload';
  idStore?: Maybe<Scalars['ID']['output']>;
  message?: Maybe<Scalars['String']['output']>;
  storesDeleted?: Maybe<Scalars['Int']['output']>;
  success?: Maybe<Scalars['Boolean']['output']>;
  usersDeleted?: Maybe<Scalars['Int']['output']>;
};

/** Opción eliminada (borrado lógico) con su grupo. */
export type DeletedProductOption = {
  __typename?: 'DeletedProductOption';
  OptionalSubProName: Scalars['String']['output'];
  exCode?: Maybe<Scalars['String']['output']>;
  groupId?: Maybe<Scalars['ID']['output']>;
  groupName?: Maybe<Scalars['String']['output']>;
  /** 1 activo, 0 eliminado; null si el grupo ya no existe */
  groupState?: Maybe<Scalars['Int']['output']>;
  opSubExPid: Scalars['ID']['output'];
  updatedAt?: Maybe<Scalars['String']['output']>;
};

export type DeliveryCashPayoutInput = {
  amount: Scalars['String']['input'];
  confirmed: Scalars['Boolean']['input'];
  idempotencyKey: Scalars['String']['input'];
  reason: Scalars['String']['input'];
  reference: Scalars['String']['input'];
  saleReference: Scalars['String']['input'];
  sessionId: Scalars['ID']['input'];
};

export type DeliveryFinancialTerms = {
  beneficiary: DeliveryParty;
  collector: DeliveryParty;
  currency: Scalars['String']['output'];
  customerFee: Scalars['String']['output'];
  customerFeeMinor: Scalars['String']['output'];
  externalCharge: Scalars['String']['output'];
  externalChargeMinor: Scalars['String']['output'];
  merchantCost?: Maybe<Scalars['String']['output']>;
  merchantCostMinor?: Maybe<Scalars['String']['output']>;
  merchantRevenue: Scalars['String']['output'];
  merchantRevenueMinor: Scalars['String']['output'];
  methodCode: Scalars['String']['output'];
  methodId: Scalars['ID']['output'];
  methodName: Scalars['String']['output'];
  methodRevision: Scalars['Int']['output'];
  mode: DeliveryMode;
  policyVersion: Scalars['Int']['output'];
  posCharge: Scalars['String']['output'];
  posChargeMinor: Scalars['String']['output'];
  providerCost?: Maybe<Scalars['String']['output']>;
  providerCostMinor?: Maybe<Scalars['String']['output']>;
  providerName?: Maybe<Scalars['String']['output']>;
  providerRef?: Maybe<Scalars['String']['output']>;
  providerType: DeliveryProvider;
  thirdPartyPayable: Scalars['String']['output'];
  thirdPartyPayableMinor: Scalars['String']['output'];
};

export type DeliveryMethod = {
  __typename?: 'DeliveryMethod';
  active: Scalars['Boolean']['output'];
  allowFeeOverride: Scalars['Boolean']['output'];
  beneficiary: DeliveryParty;
  code: Scalars['String']['output'];
  collector: DeliveryParty;
  createdAt: Scalars['DateTime']['output'];
  createdBy?: Maybe<Scalars['ID']['output']>;
  defaultFee?: Maybe<Scalars['String']['output']>;
  defaultFeeMinor?: Maybe<Scalars['String']['output']>;
  id: Scalars['ID']['output'];
  idStore: Scalars['ID']['output'];
  mode: DeliveryMode;
  name: Scalars['String']['output'];
  providerType: DeliveryProvider;
  revision: Scalars['Int']['output'];
  updatedAt: Scalars['DateTime']['output'];
  updatedBy?: Maybe<Scalars['ID']['output']>;
};

export enum DeliveryMode {
  Merchant = 'MERCHANT',
  MerchantExternal = 'MERCHANT_EXTERNAL',
  MerchantSubsidized = 'MERCHANT_SUBSIDIZED',
  MerchantSubsidizedExternal = 'MERCHANT_SUBSIDIZED_EXTERNAL',
  None = 'NONE',
  ThirdPartyCollected = 'THIRD_PARTY_COLLECTED',
  ThirdPartyDirect = 'THIRD_PARTY_DIRECT'
}

export enum DeliveryParty {
  Merchant = 'MERCHANT',
  None = 'NONE',
  Provider = 'PROVIDER'
}

export enum DeliveryProvider {
  None = 'NONE',
  Own = 'OWN',
  ThirdParty = 'THIRD_PARTY'
}

export type DeliveryQuote = DeliveryFinancialTerms & {
  __typename?: 'DeliveryQuote';
  beneficiary: DeliveryParty;
  collector: DeliveryParty;
  currency: Scalars['String']['output'];
  customerFee: Scalars['String']['output'];
  customerFeeMinor: Scalars['String']['output'];
  externalCharge: Scalars['String']['output'];
  externalChargeMinor: Scalars['String']['output'];
  merchantCost?: Maybe<Scalars['String']['output']>;
  merchantCostMinor?: Maybe<Scalars['String']['output']>;
  merchantRevenue: Scalars['String']['output'];
  merchantRevenueMinor: Scalars['String']['output'];
  methodCode: Scalars['String']['output'];
  methodId: Scalars['ID']['output'];
  methodName: Scalars['String']['output'];
  methodRevision: Scalars['Int']['output'];
  mode: DeliveryMode;
  policyVersion: Scalars['Int']['output'];
  posCharge: Scalars['String']['output'];
  posChargeMinor: Scalars['String']['output'];
  providerCost?: Maybe<Scalars['String']['output']>;
  providerCostMinor?: Maybe<Scalars['String']['output']>;
  providerName?: Maybe<Scalars['String']['output']>;
  providerRef?: Maybe<Scalars['String']['output']>;
  providerType: DeliveryProvider;
  thirdPartyPayable: Scalars['String']['output'];
  thirdPartyPayableMinor: Scalars['String']['output'];
};

export enum DeliveryStatus {
  Cancelled = 'CANCELLED',
  Delivered = 'DELIVERED',
  Dispatched = 'DISPATCHED',
  NotRequired = 'NOT_REQUIRED',
  Pending = 'PENDING'
}

export type Department = {
  __typename?: 'Department';
  cId?: Maybe<Scalars['ID']['output']>;
  code_dId?: Maybe<Scalars['String']['output']>;
  dDatCre?: Maybe<Scalars['DateTime']['output']>;
  dDatMod?: Maybe<Scalars['DateTime']['output']>;
  dId: Scalars['ID']['output'];
  dName: Scalars['String']['output'];
  dState?: Maybe<Scalars['Int']['output']>;
};

/** Single-use code shown as QR. Valid ttlSeconds from issue. */
export type DevicePairingCode = {
  __typename?: 'DevicePairingCode';
  code: Scalars['String']['output'];
  expiresAt: Scalars['DateTime']['output'];
  /** Identifies the code in the devicePaired realtime event. */
  id: Scalars['ID']['output'];
  ttlSeconds: Scalars['Int']['output'];
};

export type DevicePairingSettings = {
  __typename?: 'DevicePairingSettings';
  /** This device is paired in the store. */
  currentPaired: Scalars['Boolean']['output'];
  /** The request comes from the server computer (always admitted). */
  isServer: Scalars['Boolean']['output'];
  /** Network sign-ins require a paired device. */
  requirePairing: Scalars['Boolean']['output'];
};

export type DeviceUser = {
  __typename?: 'DeviceUser';
  createdAt?: Maybe<Scalars['DateTime']['output']>;
  dId?: Maybe<Scalars['ID']['output']>;
  dState?: Maybe<Scalars['Int']['output']>;
  deviceId?: Maybe<Scalars['String']['output']>;
  deviceName?: Maybe<Scalars['String']['output']>;
  family?: Maybe<Scalars['String']['output']>;
  id?: Maybe<Scalars['ID']['output']>;
  ip?: Maybe<Scalars['String']['output']>;
  isBot?: Maybe<Scalars['Boolean']['output']>;
  locationFormat?: Maybe<Scalars['String']['output']>;
  /** Signed in with the account asking (marks this browser's own entry). */
  mine?: Maybe<Scalars['Boolean']['output']>;
  model?: Maybe<Scalars['String']['output']>;
  os?: Maybe<Scalars['String']['output']>;
  platform?: Maybe<Scalars['String']['output']>;
  shortName?: Maybe<Scalars['String']['output']>;
  type?: Maybe<Scalars['String']['output']>;
  updatedAt?: Maybe<Scalars['DateTime']['output']>;
  userEmail?: Maybe<Scalars['String']['output']>;
  /** Account that signed in on this device (listed per account). */
  userId?: Maybe<Scalars['ID']['output']>;
  userName?: Maybe<Scalars['String']['output']>;
  version?: Maybe<Scalars['String']['output']>;
};

export type DeviceUserInput = {
  createdAt?: InputMaybe<Scalars['DateTime']['input']>;
  dId?: InputMaybe<Scalars['ID']['input']>;
  dState?: InputMaybe<Scalars['Int']['input']>;
  deviceId: Scalars['String']['input'];
  deviceName?: InputMaybe<Scalars['String']['input']>;
  family?: InputMaybe<Scalars['String']['input']>;
  id?: InputMaybe<Scalars['ID']['input']>;
  ip?: InputMaybe<Scalars['String']['input']>;
  isBot?: InputMaybe<Scalars['Boolean']['input']>;
  locationFormat?: InputMaybe<Scalars['String']['input']>;
  model?: InputMaybe<Scalars['String']['input']>;
  os?: InputMaybe<Scalars['String']['input']>;
  platform?: InputMaybe<Scalars['String']['input']>;
  shortName?: InputMaybe<Scalars['String']['input']>;
  type?: InputMaybe<Scalars['String']['input']>;
  updatedAt?: InputMaybe<Scalars['DateTime']['input']>;
  version?: InputMaybe<Scalars['String']['input']>;
};

export type DeviceUserResponse = {
  __typename?: 'DeviceUserResponse';
  data?: Maybe<DeviceUser>;
  errors?: Maybe<Array<Maybe<Errors>>>;
  message?: Maybe<Scalars['String']['output']>;
  success?: Maybe<Scalars['Boolean']['output']>;
};

export type DirectPurchaseInput = {
  cufe?: InputMaybe<Scalars['String']['input']>;
  docKind: Scalars['String']['input'];
  docNumber: Scalars['String']['input'];
  docPrefix?: InputMaybe<Scalars['String']['input']>;
  dueDate?: InputMaybe<Scalars['String']['input']>;
  issueDate: Scalars['String']['input'];
  lines: Array<DirectPurchaseLineInput>;
  notes?: InputMaybe<Scalars['String']['input']>;
  thirdPartyId: Scalars['ID']['input'];
};

export type DirectPurchaseLineInput = {
  destination?: InputMaybe<Scalars['String']['input']>;
  qty: Scalars['Int']['input'];
  taxAmount?: InputMaybe<Scalars['String']['input']>;
  taxCode?: InputMaybe<Scalars['String']['input']>;
  unitId: Scalars['ID']['input'];
  unitPrice: Scalars['String']['input'];
  unitType: Scalars['String']['input'];
};

export type DisableProductInventoryInput = {
  /** KEEP (default): stock untouched, restored with the product. WRITE_OFF: product and extras written off with audited ADJUST movements. */
  inventory?: InputMaybe<Scalars['String']['input']>;
  pId: Scalars['ID']['input'];
  /** Required with WRITE_OFF (waste, damage, return to supplier...). */
  reason?: InputMaybe<Scalars['String']['input']>;
};

export type DisableProductInventoryResult = {
  __typename?: 'DisableProductInventoryResult';
  code?: Maybe<Scalars['String']['output']>;
  details?: Maybe<Scalars['JSON']['output']>;
  keptUnits?: Maybe<Scalars['Int']['output']>;
  message: Scalars['String']['output'];
  pId?: Maybe<Scalars['ID']['output']>;
  stateChanged?: Maybe<Scalars['Boolean']['output']>;
  success: Scalars['Boolean']['output'];
  writtenOffUnits?: Maybe<Scalars['Int']['output']>;
};

export type DiscountInput = {
  type?: InputMaybe<TypeDiscount>;
  value?: InputMaybe<Scalars['Int']['input']>;
};

export type EconomicActivity = {
  __typename?: 'EconomicActivity';
  /** Código CIIU Rev. 4 A.C. (4 dígitos) */
  eaCode: Scalars['String']['output'];
  eaId: Scalars['ID']['output'];
  eaName: Scalars['String']['output'];
  eaSection: Scalars['String']['output'];
  eaSectionName: Scalars['String']['output'];
  eaState?: Maybe<Scalars['Int']['output']>;
};

export type EditExtProductFoodOptionalInput = {
  ExtProductFoodsSubOptionalAll?: InputMaybe<Array<InputMaybe<EditExtProductFoodSubOptionalInput>>>;
  OptionalProName?: InputMaybe<Scalars['String']['input']>;
  code?: InputMaybe<Scalars['String']['input']>;
  numbersOptionalMin?: InputMaybe<Scalars['Int']['input']>;
  numbersOptionalOnly?: InputMaybe<Scalars['Int']['input']>;
  opExPid?: InputMaybe<Scalars['ID']['input']>;
  pId: Scalars['ID']['input'];
  required?: InputMaybe<Scalars['Int']['input']>;
  state?: InputMaybe<Scalars['Int']['input']>;
  updatedAt?: InputMaybe<Scalars['DateTime']['input']>;
};

export type EditExtProductFoodSubOptionalInput = {
  OptionalSubProName?: InputMaybe<Scalars['String']['input']>;
  exCode?: InputMaybe<Scalars['String']['input']>;
  exCodeOptionExtra?: InputMaybe<Scalars['String']['input']>;
  idStore?: InputMaybe<Scalars['ID']['input']>;
  opExPid?: InputMaybe<Scalars['ID']['input']>;
  opSubExPid?: InputMaybe<Scalars['ID']['input']>;
  pId?: InputMaybe<Scalars['ID']['input']>;
  state?: InputMaybe<Scalars['Int']['input']>;
};

export type EmployeeAccessChallenge = {
  __typename?: 'EmployeeAccessChallenge';
  channel: EmployeeAccessChallengeChannel;
  /** Secreto del dispositivo que inició la verificación (no compartir). */
  claim: Scalars['String']['output'];
  destination: Scalars['String']['output'];
  expiresAt: Scalars['DateTime']['output'];
};

export enum EmployeeAccessChallengeChannel {
  Email = 'EMAIL',
  Whatsapp = 'WHATSAPP'
}

export type EmployeeAccessLock = {
  __typename?: 'EmployeeAccessLock';
  reason: EmployeeAccessLockReason;
  /** Cuándo puede volver a intentarlo */
  retryAt: Scalars['DateTime']['output'];
};

export enum EmployeeAccessLockReason {
  /** Demasiados intentos de contraseña */
  PasswordAttempts = 'PASSWORD_ATTEMPTS',
  /** Demasiados códigos de recuperación por WhatsApp */
  RecoveryCodes = 'RECOVERY_CODES'
}

export enum EmployeeAccessMethod {
  EmailCode = 'EMAIL_CODE',
  Password = 'PASSWORD',
  Session = 'SESSION'
}

export type EmployeeAccessMethods = {
  __typename?: 'EmployeeAccessMethods';
  emailCode: Scalars['Boolean']['output'];
  password: Scalars['Boolean']['output'];
  session: Scalars['Boolean']['output'];
  /** Código por WhatsApp al número que registró el comercio. */
  whatsappCode: Scalars['Boolean']['output'];
};

export type EmployeeAccessPreview = {
  __typename?: 'EmployeeAccessPreview';
  claimed: Scalars['Boolean']['output'];
  /** El comercio exige dispositivos vinculados y este no lo está: vincularlo antes de continuar. */
  devicePairingRequired: Scalars['Boolean']['output'];
  employeeName: Scalars['String']['output'];
  expiresAt?: Maybe<Scalars['DateTime']['output']>;
  maskedEmail?: Maybe<Scalars['String']['output']>;
  maskedPhone?: Maybe<Scalars['String']['output']>;
  methods: EmployeeAccessMethods;
  roleName: Scalars['String']['output'];
  sessionMatches: Scalars['Boolean']['output'];
  sessionMismatch: Scalars['Boolean']['output'];
  /** GENERATED | REDEEMED | EXPIRED | REVOKED | INVALID */
  status: Scalars['String']['output'];
  storeName: Scalars['String']['output'];
};

export type EmployeeAccessState = {
  __typename?: 'EmployeeAccessState';
  /** Alguien inició la verificación por correo con este QR. */
  claimed: Scalars['Boolean']['output'];
  codeId: Scalars['ID']['output'];
  expiresAt: Scalars['DateTime']['output'];
  redeemedAt?: Maybe<Scalars['DateTime']['output']>;
  revokedAt?: Maybe<Scalars['DateTime']['output']>;
  sessionActive: Scalars['Boolean']['output'];
  sessionExpiresAt?: Maybe<Scalars['DateTime']['output']>;
  status: EmployeeAccessStatus;
  ttlSeconds: Scalars['Int']['output'];
};

/** GENERATED | REDEEMED | EXPIRED | REVOKED */
export enum EmployeeAccessStatus {
  Expired = 'EXPIRED',
  Generated = 'GENERATED',
  Redeemed = 'REDEEMED',
  Revoked = 'REVOKED'
}

export type EmployeeAccessUser = {
  __typename?: 'EmployeeAccessUser';
  email: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  name: Scalars['String']['output'];
};

export type EmployeeActivityItem = {
  __typename?: 'EmployeeActivityItem';
  actorEmail?: Maybe<Scalars['String']['output']>;
  /** Quién hizo la acción. */
  actorName?: Maybe<Scalars['String']['output']>;
  at: Scalars['DateTime']['output'];
  /** Detalles (rol anterior/nuevo, canal, etc.). */
  details?: Maybe<Scalars['JSON']['output']>;
  /** A qué empleado (tal como se llamaba en ese momento). */
  eId?: Maybe<Scalars['ID']['output']>;
  employeeEmail?: Maybe<Scalars['String']['output']>;
  employeeName?: Maybe<Scalars['String']['output']>;
  id: Scalars['ID']['output'];
  /** EMPLOYEE_INVITED | EMPLOYEE_INVITATION_RESENT | EMPLOYEE_INVITATION_REVOKED | EMPLOYEE_INVITATION_ACCEPTED | EMPLOYEE_ROLE_CHANGED | EMPLOYEE_SUSPENDED | EMPLOYEE_REACTIVATED | EMPLOYEE_REMOVED | STORE_OWNERSHIP_TRANSFERRED */
  type: Scalars['String']['output'];
};

export type EmployeeActivityResponse = {
  __typename?: 'EmployeeActivityResponse';
  data: Array<EmployeeActivityItem>;
  total: Scalars['Int']['output'];
};

export type EmployeeCashSession = {
  __typename?: 'EmployeeCashSession';
  approvedByEmployee: Scalars['Boolean']['output'];
  businessDate: Scalars['String']['output'];
  closedAt?: Maybe<Scalars['String']['output']>;
  closedByEmployee: Scalars['Boolean']['output'];
  id: Scalars['ID']['output'];
  openedAt: Scalars['String']['output'];
  openedByEmployee: Scalars['Boolean']['output'];
  registerName: Scalars['String']['output'];
  status: Scalars['String']['output'];
};

export type EmployeeCashSessionDetail = {
  __typename?: 'EmployeeCashSessionDetail';
  events: Array<EmployeeCashSessionEvent>;
  hasMore: Scalars['Boolean']['output'];
  products: Array<EmployeeSalesCount>;
  productsTruncated: Scalars['Boolean']['output'];
  session: EmployeeCashSession;
  summary?: Maybe<EmployeeCashSessionTotals>;
  traceAvailable: Scalars['Boolean']['output'];
};

export type EmployeeCashSessionEvent = {
  __typename?: 'EmployeeCashSessionEvent';
  amountMinor?: Maybe<Scalars['String']['output']>;
  at: Scalars['String']['output'];
  direction?: Maybe<Scalars['String']['output']>;
  id: Scalars['ID']['output'];
  kind: Scalars['String']['output'];
  method?: Maybe<Scalars['String']['output']>;
  reason?: Maybe<Scalars['String']['output']>;
  reference?: Maybe<Scalars['String']['output']>;
  status?: Maybe<Scalars['String']['output']>;
};

export type EmployeeCashSessionTotals = {
  __typename?: 'EmployeeCashSessionTotals';
  collectedMinor: Scalars['String']['output'];
  count: Scalars['Int']['output'];
  merchandiseMinor: Scalars['String']['output'];
  refundedMinor: Scalars['String']['output'];
};

export type EmployeeCashSessionsPage = {
  __typename?: 'EmployeeCashSessionsPage';
  hasMore: Scalars['Boolean']['output'];
  sessions: Array<EmployeeCashSession>;
};

export type EmployeeInvitation = {
  __typename?: 'EmployeeInvitation';
  acceptedAt?: Maybe<Scalars['DateTime']['output']>;
  channel: InvitationChannel;
  createdAt?: Maybe<Scalars['DateTime']['output']>;
  error?: Maybe<Scalars['String']['output']>;
  expiresAt: Scalars['DateTime']['output'];
  idInvitation: Scalars['ID']['output'];
  recipient: Scalars['String']['output'];
  senderType: Scalars['String']['output'];
  sentAt?: Maybe<Scalars['DateTime']['output']>;
  /** PENDING | SENT | FAILED | ACCEPTED | REVOKED | EXPIRED */
  status: Scalars['String']['output'];
};

export type EmployeeMember = {
  __typename?: 'EmployeeMember';
  acceptedAt?: Maybe<Scalars['DateTime']['output']>;
  /** Bloqueos activos por reintentos (contraseña o códigos de recuperación). Google nunca se bloquea por esto. */
  accessLocks: Array<EmployeeAccessLock>;
  createdAt?: Maybe<Scalars['DateTime']['output']>;
  eId: Scalars['ID']['output'];
  email?: Maybe<Scalars['String']['output']>;
  isOwner: Scalars['Boolean']['output'];
  isSelf: Scalars['Boolean']['output'];
  lastInvitation?: Maybe<EmployeeInvitation>;
  name?: Maybe<Scalars['String']['output']>;
  phone?: Maybe<Scalars['String']['output']>;
  role?: Maybe<EmployeeRoleRef>;
  status: EmployeeStatus;
};

export type EmployeeMembersResponse = {
  __typename?: 'EmployeeMembersResponse';
  data: Array<EmployeeMember>;
  pagination: Pagination;
};

export type EmployeeRoleRef = {
  __typename?: 'EmployeeRoleRef';
  idRole: Scalars['ID']['output'];
  name: Scalars['String']['output'];
};

export type EmployeeRoleUpdate = {
  __typename?: 'EmployeeRoleUpdate';
  eId: Scalars['ID']['output'];
  role: EmployeeRoleRef;
};

/** Una acción sobre empleados del comercio (auditoría). */
export type EmployeeSalesAnalytics = {
  __typename?: 'EmployeeSalesAnalytics';
  available: Scalars['Boolean']['output'];
  averageMinor: Scalars['String']['output'];
  byDay: Array<EmployeeSalesDay>;
  byHour: Array<EmployeeSalesHour>;
  count: Scalars['Int']['output'];
  from: Scalars['String']['output'];
  merchandiseMinor: Scalars['String']['output'];
  paymentMethods: Array<EmployeeSalesMoneyGroup>;
  products: Array<EmployeeSalesCount>;
  refunds?: Maybe<EmployeeSalesRefunds>;
  timezone: Scalars['String']['output'];
  to: Scalars['String']['output'];
};

export type EmployeeSalesCount = {
  __typename?: 'EmployeeSalesCount';
  count: Scalars['Int']['output'];
  label: Scalars['String']['output'];
};

export type EmployeeSalesDay = {
  __typename?: 'EmployeeSalesDay';
  amountMinor: Scalars['String']['output'];
  count: Scalars['Int']['output'];
  date: Scalars['String']['output'];
};

export type EmployeeSalesHour = {
  __typename?: 'EmployeeSalesHour';
  count: Scalars['Int']['output'];
  hour: Scalars['Int']['output'];
};

export type EmployeeSalesMoneyGroup = {
  __typename?: 'EmployeeSalesMoneyGroup';
  amountMinor: Scalars['String']['output'];
  count: Scalars['Int']['output'];
  label: Scalars['String']['output'];
};

export type EmployeeSalesRefunds = {
  __typename?: 'EmployeeSalesRefunds';
  amountMinor: Scalars['String']['output'];
  count: Scalars['Int']['output'];
  reasons: Array<EmployeeSalesMoneyGroup>;
  sales: Scalars['Int']['output'];
};

export enum EmployeeStatus {
  Active = 'ACTIVE',
  Invited = 'INVITED',
  Revoked = 'REVOKED',
  Suspended = 'SUSPENDED'
}

export type EmployeesAffected = {
  __typename?: 'EmployeesAffected';
  affectedCount: Scalars['Int']['output'];
  success: Scalars['Boolean']['output'];
};

/** Documento de gasto (no es una compra de mercancía: no toca inventario ni costo de ventas). */
export type Expense = {
  __typename?: 'Expense';
  accountingDate: Scalars['String']['output'];
  /** Saldo por pagar (solo gastos a crédito vigentes). */
  balance: Scalars['String']['output'];
  deductible: Scalars['String']['output'];
  docKind: Scalars['String']['output'];
  docLabel?: Maybe<Scalars['String']['output']>;
  dueDate: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  issueDate: Scalars['String']['output'];
  lines: Array<ExpenseLine>;
  nonRecoverable: Scalars['String']['output'];
  notes?: Maybe<Scalars['String']['output']>;
  number: Scalars['Int']['output'];
  paid: Scalars['String']['output'];
  /** CASH | BANK | CREDIT */
  paymentMode: Scalars['String']['output'];
  payments: Array<ExpensePayment>;
  reference?: Maybe<Scalars['String']['output']>;
  /** POSTED | VOIDED */
  status: Scalars['String']['output'];
  subtotal: Scalars['String']['output'];
  supplierName?: Maybe<Scalars['String']['output']>;
  tax: Scalars['String']['output'];
  thirdPartyId?: Maybe<Scalars['ID']['output']>;
  total: Scalars['String']['output'];
  voidReason?: Maybe<Scalars['String']['output']>;
};

export type ExpenseCategoriesPayload = {
  __typename?: 'ExpenseCategoriesPayload';
  categories: Array<ExpenseCategory>;
  code?: Maybe<Scalars['String']['output']>;
  message?: Maybe<Scalars['String']['output']>;
  success: Scalars['Boolean']['output'];
};

/** Categoría de gasto: cada una apunta a un concepto contable que el comercio puede remapear. */
export type ExpenseCategory = {
  __typename?: 'ExpenseCategory';
  description: Scalars['String']['output'];
  key: Scalars['String']['output'];
  label: Scalars['String']['output'];
};

export type ExpenseCategoryTotal = {
  __typename?: 'ExpenseCategoryTotal';
  amount: Scalars['String']['output'];
  categoryKey: Scalars['String']['output'];
  categoryLabel: Scalars['String']['output'];
  count: Scalars['Int']['output'];
};

export type ExpenseInput = {
  accountingDate?: InputMaybe<Scalars['String']['input']>;
  /** ELECTRONIC_INVOICE | SUPPORT_DOCUMENT | EQUIVALENT_DOCUMENT | POS_TICKET | NO_DOCUMENT */
  docKind: Scalars['String']['input'];
  docNumber?: InputMaybe<Scalars['String']['input']>;
  docPrefix?: InputMaybe<Scalars['String']['input']>;
  dueDate?: InputMaybe<Scalars['String']['input']>;
  issueDate: Scalars['String']['input'];
  lines: Array<ExpenseLineInput>;
  notes?: InputMaybe<Scalars['String']['input']>;
  /** CASH | BANK | CREDIT */
  paymentMode: Scalars['String']['input'];
  reference?: InputMaybe<Scalars['String']['input']>;
  /** CASH: caja abierta de donde sale el efectivo. */
  sessionId?: InputMaybe<Scalars['ID']['input']>;
  thirdPartyId?: InputMaybe<Scalars['ID']['input']>;
};

export type ExpenseLine = {
  __typename?: 'ExpenseLine';
  amount: Scalars['String']['output'];
  categoryKey: Scalars['String']['output'];
  categoryLabel: Scalars['String']['output'];
  deductible: Scalars['String']['output'];
  description: Scalars['String']['output'];
  nonRecoverable: Scalars['String']['output'];
  tax: Scalars['String']['output'];
};

export type ExpenseLineInput = {
  amount: Scalars['String']['input'];
  categoryKey: Scalars['String']['input'];
  description: Scalars['String']['input'];
  taxAmount?: InputMaybe<Scalars['String']['input']>;
  /** DEDUCTIBLE | NON_RECOVERABLE (por defecto). DEDUCTIBLE exige factura, documento soporte o equivalente. */
  taxTreatment?: InputMaybe<Scalars['String']['input']>;
};

export type ExpensePage = {
  __typename?: 'ExpensePage';
  items: Array<Expense>;
  total: Scalars['Int']['output'];
};

export type ExpensePagePayload = {
  __typename?: 'ExpensePagePayload';
  code?: Maybe<Scalars['String']['output']>;
  message?: Maybe<Scalars['String']['output']>;
  page?: Maybe<ExpensePage>;
  success: Scalars['Boolean']['output'];
};

export type ExpensePayload = {
  __typename?: 'ExpensePayload';
  code?: Maybe<Scalars['String']['output']>;
  expense?: Maybe<Expense>;
  message?: Maybe<Scalars['String']['output']>;
  success: Scalars['Boolean']['output'];
};

export type ExpensePayment = {
  __typename?: 'ExpensePayment';
  accountingDate: Scalars['String']['output'];
  amount: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  /** CASH | BANK */
  method: Scalars['String']['output'];
  number: Scalars['Int']['output'];
  reference?: Maybe<Scalars['String']['output']>;
};

export type ExpensePaymentInput = {
  amount: Scalars['String']['input'];
  /** CASH | BANK */
  method: Scalars['String']['input'];
  reference?: InputMaybe<Scalars['String']['input']>;
  sessionId?: InputMaybe<Scalars['ID']['input']>;
};

export type ExpenseSummary = {
  __typename?: 'ExpenseSummary';
  byCategory: Array<ExpenseCategoryTotal>;
  count: Scalars['Int']['output'];
  from: Scalars['String']['output'];
  to: Scalars['String']['output'];
  total: Scalars['String']['output'];
};

export type ExpenseSummaryPayload = {
  __typename?: 'ExpenseSummaryPayload';
  code?: Maybe<Scalars['String']['output']>;
  message?: Maybe<Scalars['String']['output']>;
  success: Scalars['Boolean']['output'];
  summary?: Maybe<ExpenseSummary>;
};

export type ExtProductFood = {
  __typename?: 'ExtProductFood';
  availableStock?: Maybe<Scalars['Int']['output']>;
  /** Id del complemento original del catálogo cuando esta fila es la copia vendida. */
  catalogExtraId?: Maybe<Scalars['ID']['output']>;
  createdAt?: Maybe<Scalars['DateTime']['output']>;
  exPid?: Maybe<Scalars['ID']['output']>;
  exState?: Maybe<Scalars['Int']['output']>;
  /** Nombre del archivo de imagen del complemento (servido por /api/images) */
  extraImage?: Maybe<Scalars['String']['output']>;
  extraName?: Maybe<Scalars['String']['output']>;
  extraPrice?: Maybe<Scalars['Float']['output']>;
  manageStock?: Maybe<Scalars['Boolean']['output']>;
  newExtraPrice?: Maybe<Scalars['Float']['output']>;
  pId: Scalars['ID']['output'];
  previousStock?: Maybe<Scalars['Int']['output']>;
  quantity?: Maybe<Scalars['Int']['output']>;
  reservedStock?: Maybe<Scalars['Int']['output']>;
  shortageStock?: Maybe<Scalars['Int']['output']>;
  state?: Maybe<Scalars['Int']['output']>;
  stock?: Maybe<Scalars['Int']['output']>;
  updatedAt?: Maybe<Scalars['DateTime']['output']>;
};

export type ExtProductFoodInput = {
  createdAt?: InputMaybe<Scalars['String']['input']>;
  exPid?: InputMaybe<Scalars['String']['input']>;
  exState?: InputMaybe<Scalars['Int']['input']>;
  extraName?: InputMaybe<Scalars['String']['input']>;
  extraPrice?: InputMaybe<Scalars['Float']['input']>;
  manageStock?: InputMaybe<Scalars['Boolean']['input']>;
  newExtraPrice?: InputMaybe<Scalars['Float']['input']>;
  pId?: InputMaybe<Scalars['String']['input']>;
  quantity?: InputMaybe<Scalars['Int']['input']>;
  state?: InputMaybe<Scalars['Int']['input']>;
  stock?: InputMaybe<Scalars['Int']['input']>;
  updatedAt?: InputMaybe<Scalars['String']['input']>;
};

export type ExtProductFoodOptional = {
  __typename?: 'ExtProductFoodOptional';
  ExtProductFoodsSubOptionalAll?: Maybe<Array<Maybe<ExtProductFoodSubOptional>>>;
  OptionalProName?: Maybe<Scalars['String']['output']>;
  /** Id del opcional original del catálogo cuando esta fila es la copia vendida. */
  catalogOptionalId?: Maybe<Scalars['ID']['output']>;
  code?: Maybe<Scalars['String']['output']>;
  createdAt?: Maybe<Scalars['DateTime']['output']>;
  numbersOptionalMin?: Maybe<Scalars['Int']['output']>;
  numbersOptionalOnly?: Maybe<Scalars['Int']['output']>;
  opExPid?: Maybe<Scalars['ID']['output']>;
  pId: Scalars['ID']['output'];
  required?: Maybe<Scalars['Int']['output']>;
  state?: Maybe<Scalars['Int']['output']>;
  updatedAt?: Maybe<Scalars['DateTime']['output']>;
};

export type ExtProductFoodOptionalInput = {
  ExtProductFoodsSubOptionalAll?: InputMaybe<Array<InputMaybe<ExtProductFoodSubOptionalInput>>>;
  OptionalProName?: InputMaybe<Scalars['String']['input']>;
  code?: InputMaybe<Scalars['String']['input']>;
  createdAt?: InputMaybe<Scalars['String']['input']>;
  numbersOptionalMin?: InputMaybe<Scalars['Int']['input']>;
  numbersOptionalOnly?: InputMaybe<Scalars['Int']['input']>;
  opExPid?: InputMaybe<Scalars['String']['input']>;
  pId?: InputMaybe<Scalars['String']['input']>;
  required?: InputMaybe<Scalars['Int']['input']>;
  state?: InputMaybe<Scalars['Int']['input']>;
  updatedAt?: InputMaybe<Scalars['String']['input']>;
};

export type ExtProductFoodSubOptional = {
  __typename?: 'ExtProductFoodSubOptional';
  OptionalSubProName?: Maybe<Scalars['String']['output']>;
  /** Id de la sub-opción original del catálogo cuando esta fila es la copia vendida. */
  catalogSubOptionalId?: Maybe<Scalars['ID']['output']>;
  check?: Maybe<Scalars['Boolean']['output']>;
  createdAt?: Maybe<Scalars['DateTime']['output']>;
  exCode?: Maybe<Scalars['String']['output']>;
  exCodeOptionExtra?: Maybe<Scalars['String']['output']>;
  idStore?: Maybe<Scalars['ID']['output']>;
  opExPid?: Maybe<Scalars['ID']['output']>;
  opSubExPid?: Maybe<Scalars['ID']['output']>;
  pId?: Maybe<Scalars['ID']['output']>;
  state?: Maybe<Scalars['Int']['output']>;
  updatedAt?: Maybe<Scalars['DateTime']['output']>;
};

export type ExtProductFoodSubOptionalInput = {
  OptionalSubProName?: InputMaybe<Scalars['String']['input']>;
  check?: InputMaybe<Scalars['Boolean']['input']>;
  createdAt?: InputMaybe<Scalars['String']['input']>;
  exCode?: InputMaybe<Scalars['String']['input']>;
  exCodeOptionExtra?: InputMaybe<Scalars['String']['input']>;
  idStore?: InputMaybe<Scalars['String']['input']>;
  opExPid?: InputMaybe<Scalars['String']['input']>;
  opSubExPid?: InputMaybe<Scalars['String']['input']>;
  pId?: InputMaybe<Scalars['String']['input']>;
  state?: InputMaybe<Scalars['Int']['input']>;
  updatedAt?: InputMaybe<Scalars['String']['input']>;
};

export type ExtraProductImage = {
  __typename?: 'ExtraProductImage';
  exPid: Scalars['ID']['output'];
  extraImage?: Maybe<Scalars['String']['output']>;
};

export type Feature = {
  __typename?: 'Feature';
  fId?: Maybe<Scalars['ID']['output']>;
  hpqrDatCre?: Maybe<Scalars['String']['output']>;
  hpqrDatMod?: Maybe<Scalars['String']['output']>;
  hpqrQuestion?: Maybe<Scalars['String']['output']>;
  hpqrState?: Maybe<Scalars['String']['output']>;
  thpId?: Maybe<Scalars['ID']['output']>;
  typeFeature?: Maybe<TypeFeature>;
};

/** A persisted filter-config record. `filterTabs` is the parsed JSON column. */
export type FilterConfig = {
  __typename?: 'FilterConfig';
  active: Scalars['Boolean']['output'];
  createdAt?: Maybe<Scalars['DateTime']['output']>;
  filterTabs: Array<FilterTab>;
  id: Scalars['ID']['output'];
  idStore?: Maybe<Scalars['ID']['output']>;
  priority: Scalars['Int']['output'];
  updatedAt?: Maybe<Scalars['DateTime']['output']>;
};

/** A logical group of filter values within a tab (e.g. "Ordenar por"). */
export type FilterGroup = {
  __typename?: 'FilterGroup';
  description: Scalars['String']['output'];
  displayType: Scalars['String']['output'];
  /** Ícono por defecto aplicado a los valores del grupo que no definan uno propio. */
  icon?: Maybe<Scalars['String']['output']>;
  id: Scalars['String']['output'];
  /** Variable de la query a la que se mapea este grupo (ej. 'categories', 'orderBy', 'priceRange', 'pState'). */
  queryKey?: Maybe<Scalars['String']['output']>;
  /** Modo de selección: 'single' o 'multi'. */
  selectionMode?: Maybe<Scalars['String']['output']>;
  /** Fuente dinámica de valores (ej. 'PRODUCT_CATEGORIES'). Si está presente, los valores se cargan en runtime. */
  source?: Maybe<Scalars['String']['output']>;
  values: Array<FilterValue>;
};

export type FilterGroupInput = {
  description: Scalars['String']['input'];
  displayType: Scalars['String']['input'];
  icon?: InputMaybe<Scalars['String']['input']>;
  id: Scalars['String']['input'];
  queryKey?: InputMaybe<Scalars['String']['input']>;
  selectionMode?: InputMaybe<Scalars['String']['input']>;
  source?: InputMaybe<Scalars['String']['input']>;
  values: Array<FilterValueInput>;
};

/** A top-level filter tab (BASIC | CATEGORY | PAYMENT). */
export type FilterTab = {
  __typename?: 'FilterTab';
  filterGroups: Array<FilterGroup>;
  id: Scalars['String']['output'];
  name: Scalars['String']['output'];
};

export type FilterTabInput = {
  filterGroups: Array<FilterGroupInput>;
  id: Scalars['String']['input'];
  name: Scalars['String']['input'];
};

/** A single selectable value within a filter group (e.g. "Entrega", "Grátis"). */
export type FilterValue = {
  __typename?: 'FilterValue';
  description: Scalars['String']['output'];
  /** Nombre del ícono del mapa Icons de pkg-components (ej. 'IconStar'). */
  icon?: Maybe<Scalars['String']['output']>;
  id?: Maybe<Scalars['String']['output']>;
  imageUrn?: Maybe<Scalars['String']['output']>;
  value?: Maybe<Scalars['String']['output']>;
};

export type FilterValueInput = {
  description: Scalars['String']['input'];
  icon?: InputMaybe<Scalars['String']['input']>;
  id?: InputMaybe<Scalars['String']['input']>;
  imageUrn?: InputMaybe<Scalars['String']['input']>;
  value?: InputMaybe<Scalars['String']['input']>;
};

export type FinalizeCashCloseInput = {
  confirmedTransfer: Scalars['Boolean']['input'];
  destination?: InputMaybe<Scalars['String']['input']>;
  idempotencyKey: Scalars['String']['input'];
  reason?: InputMaybe<Scalars['String']['input']>;
  retained: Scalars['String']['input'];
  sessionId: Scalars['ID']['input'];
  version: Scalars['Int']['input'];
};

/** One notification per persisted refund/cancellation state. The id is stable across reads. */
export type FinancialActivityItem = {
  __typename?: 'FinancialActivityItem';
  actorId: Scalars['String']['output'];
  actorName?: Maybe<Scalars['String']['output']>;
  amountMinor: Scalars['String']['output'];
  cancellation: Scalars['Boolean']['output'];
  id: Scalars['ID']['output'];
  kind: FinancialActivityKind;
  methodKind?: Maybe<Scalars['String']['output']>;
  methodName?: Maybe<Scalars['String']['output']>;
  occurredAt: Scalars['String']['output'];
  reason: Scalars['String']['output'];
  saleReference: Scalars['String']['output'];
  scope?: Maybe<FinancialActivityScope>;
};

export enum FinancialActivityKind {
  OrderCancelledUnpaid = 'ORDER_CANCELLED_UNPAID',
  RefundCompleted = 'REFUND_COMPLETED',
  RefundPending = 'REFUND_PENDING',
  RefundRejected = 'REFUND_REJECTED'
}

export enum FinancialActivityScope {
  Partial = 'PARTIAL',
  Total = 'TOTAL'
}

export enum FinancialPaymentKind {
  BankTransfer = 'BANK_TRANSFER',
  Card = 'CARD',
  Cash = 'CASH',
  DigitalWallet = 'DIGITAL_WALLET',
  Other = 'OTHER',
  Unknown = 'UNKNOWN'
}

export type FindProductByBarcodeResult = {
  __typename?: 'FindProductByBarcodeResult';
  /** Código normalizado que se consultó (para precargar el formulario de creación). */
  barcode?: Maybe<Scalars['String']['output']>;
  data?: Maybe<ProductFood>;
  message?: Maybe<Scalars['String']['output']>;
  status?: Maybe<Scalars['String']['output']>;
  success?: Maybe<Scalars['Boolean']['output']>;
};

export type FloorLayoutInput = {
  /** { x, z, rotation, chairs: [{ x, z, rotation }] | null } en metros/radianes; null = distribución automática. */
  layout?: InputMaybe<Scalars['JSON']['input']>;
  tableId: Scalars['ID']['input'];
};

export type FloorLayoutResult = {
  __typename?: 'FloorLayoutResult';
  code?: Maybe<Scalars['String']['output']>;
  message: Scalars['String']['output'];
  saved?: Maybe<Scalars['Int']['output']>;
  success: Scalars['Boolean']['output'];
};

export type FloorTable = {
  __typename?: 'FloorTable';
  /** Saved floor-plan arrangement { x, z, rotation, chairs[] } (meters/radians); null = automatic. */
  layout?: Maybe<Scalars['JSON']['output']>;
  /** Joined to another table's tab ('Unida a Mesa X'); its status and session are that tab's. */
  linkedTo?: Maybe<GroupTable>;
  /** Occupied by a tab handled by another employee: no detail without tables.read_all. */
  restricted: Scalars['Boolean']['output'];
  seats?: Maybe<Scalars['Int']['output']>;
  section?: Maybe<Scalars['String']['output']>;
  session?: Maybe<TableSession>;
  status: TableOperationalStatus;
  tableId: Scalars['ID']['output'];
  tableName: Scalars['String']['output'];
  tableState: Scalars['Int']['output'];
};

export type GeneralLedger = {
  __typename?: 'GeneralLedger';
  accountId: Scalars['ID']['output'];
  /** Avisos de esta cuenta al cierre del periodo, si es de banco o de fondos pendientes. */
  alerts: Array<MoneyAlert>;
  /** Saldo al cierre del periodo completo, aunque la lista de movimientos venga limitada. */
  closingBalance: Scalars['String']['output'];
  code: Scalars['String']['output'];
  from: Scalars['String']['output'];
  /** Primeros movimientos del periodo (limit, por defecto 200), del más antiguo al más reciente. */
  movements: Array<GeneralLedgerMovement>;
  name: Scalars['String']['output'];
  normalSide: Scalars['String']['output'];
  openingBalance: Scalars['String']['output'];
  to: Scalars['String']['output'];
  /** Asientos del periodo que mueven la cuenta; mayor que movements.length si la lista está limitada. */
  totalMovements: Scalars['Int']['output'];
};

export type GeneralLedgerMovement = {
  __typename?: 'GeneralLedgerMovement';
  accountingDate: Scalars['String']['output'];
  /** Running balance on the account's normal side. */
  balance: Scalars['String']['output'];
  credit: Scalars['String']['output'];
  debit: Scalars['String']['output'];
  description: Scalars['String']['output'];
  entryId: Scalars['ID']['output'];
  number: Scalars['Int']['output'];
};

export type GeneratedEmployeeAccess = {
  __typename?: 'GeneratedEmployeeAccess';
  claimed: Scalars['Boolean']['output'];
  codeId: Scalars['ID']['output'];
  employeeName: Scalars['String']['output'];
  expiresAt: Scalars['DateTime']['output'];
  redeemedAt?: Maybe<Scalars['DateTime']['output']>;
  revokedAt?: Maybe<Scalars['DateTime']['output']>;
  roleName: Scalars['String']['output'];
  sessionActive: Scalars['Boolean']['output'];
  sessionExpiresAt?: Maybe<Scalars['DateTime']['output']>;
  status: EmployeeAccessStatus;
  storeName: Scalars['String']['output'];
  ttlSeconds: Scalars['Int']['output'];
  /** Enlace de un solo uso codificado en el QR (solo se devuelve al generarlo). */
  url: Scalars['String']['output'];
};

export type GoalData = {
  __typename?: 'GoalData';
  dailyGoal?: Maybe<Scalars['Float']['output']>;
  idStore?: Maybe<Scalars['ID']['output']>;
};

export type GoodsReceipt = {
  __typename?: 'GoodsReceipt';
  accountingDate: Scalars['String']['output'];
  /** NOT_INVOICED | PARTIALLY_INVOICED | INVOICED | RETURNED | NOT_APPLICABLE (derivado de las líneas). */
  billingStatus: Scalars['String']['output'];
  cost: Scalars['String']['output'];
  createdBy: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  invoicedUnits: Scalars['Int']['output'];
  lines: Array<GoodsReceiptLine>;
  notes?: Maybe<Scalars['String']['output']>;
  number: Scalars['Int']['output'];
  pendingUnits: Scalars['Int']['output'];
  /** Valor por facturar: suma de qtyPending × unitCost de las líneas (0.00 si no está POSTED); misma regla de goodsReceiptsSummary.pendingValue. */
  pendingValue: Scalars['String']['output'];
  purchaseOrderId?: Maybe<Scalars['ID']['output']>;
  purchaseOrderNumber?: Maybe<Scalars['Int']['output']>;
  receivedAt: Scalars['String']['output'];
  returnedUnits: Scalars['Int']['output'];
  reverseReason?: Maybe<Scalars['String']['output']>;
  reversedAt?: Maybe<Scalars['String']['output']>;
  reversedBy?: Maybe<Scalars['String']['output']>;
  status: Scalars['String']['output'];
  supplierName?: Maybe<Scalars['String']['output']>;
  thirdPartyId: Scalars['ID']['output'];
  units: Scalars['Int']['output'];
};

export type GoodsReceiptInput = {
  lines: Array<GoodsReceiptLineInput>;
  notes?: InputMaybe<Scalars['String']['input']>;
  purchaseOrderId?: InputMaybe<Scalars['ID']['input']>;
  thirdPartyId: Scalars['ID']['input'];
};

/** Recepción de mercancía: único documento de compras que mueve inventario (Dr Inventario / Cr Recepciones por facturar). */
export type GoodsReceiptLine = {
  __typename?: 'GoodsReceiptLine';
  cost: Scalars['String']['output'];
  expiresAt?: Maybe<Scalars['String']['output']>;
  id: Scalars['ID']['output'];
  lineNo: Scalars['Int']['output'];
  lotCode?: Maybe<Scalars['String']['output']>;
  /** Valor por facturar de la línea: qtyPending × unitCost (0.00 si la recepción fue revertida). */
  pendingValue: Scalars['String']['output'];
  purchaseOrderLineId?: Maybe<Scalars['ID']['output']>;
  qty: Scalars['Int']['output'];
  qtyInvoiced: Scalars['Int']['output'];
  /** Cantidad pedida en la línea de la OC (null en recepción directa). */
  qtyOrdered?: Maybe<Scalars['Int']['output']>;
  /** Recibido − facturado − devuelto (0 si la recepción fue revertida). */
  qtyPending: Scalars['Int']['output'];
  qtyReturned: Scalars['Int']['output'];
  /** Costo unitario antes de impuestos descontables; provisional hasta la factura. */
  unitCost: Scalars['String']['output'];
  unitId: Scalars['ID']['output'];
  unitName?: Maybe<Scalars['String']['output']>;
  unitType: Scalars['String']['output'];
};

export type GoodsReceiptLineInput = {
  expiresAt?: InputMaybe<Scalars['String']['input']>;
  lotCode?: InputMaybe<Scalars['String']['input']>;
  purchaseOrderLineId?: InputMaybe<Scalars['ID']['input']>;
  qty: Scalars['Int']['input'];
  unitCost?: InputMaybe<Scalars['String']['input']>;
  unitId: Scalars['ID']['input'];
  unitType: Scalars['String']['input'];
};

/** Fila de kardex ligada a la recepción: entrada, reverso o devolución al proveedor previa a la factura. Las devoluciones con nota crédito se consultan en la factura. */
export type GoodsReceiptMovement = {
  __typename?: 'GoodsReceiptMovement';
  createdAt: Scalars['String']['output'];
  delta: Scalars['Int']['output'];
  id: Scalars['ID']['output'];
  /** RECEIPT | REVERSAL | RETURN */
  kind: Scalars['String']['output'];
  note?: Maybe<Scalars['String']['output']>;
  reference?: Maybe<Scalars['Int']['output']>;
  unitCost?: Maybe<Scalars['String']['output']>;
  unitId: Scalars['ID']['output'];
  unitName?: Maybe<Scalars['String']['output']>;
  unitType?: Maybe<Scalars['String']['output']>;
  value?: Maybe<Scalars['String']['output']>;
};

export type GoodsReceiptMovementsPayload = {
  __typename?: 'GoodsReceiptMovementsPayload';
  code?: Maybe<Scalars['String']['output']>;
  items: Array<GoodsReceiptMovement>;
  message?: Maybe<Scalars['String']['output']>;
  success: Scalars['Boolean']['output'];
};

export type GoodsReceiptPayload = {
  __typename?: 'GoodsReceiptPayload';
  code?: Maybe<Scalars['String']['output']>;
  message?: Maybe<Scalars['String']['output']>;
  receipt?: Maybe<GoodsReceipt>;
  success: Scalars['Boolean']['output'];
};

export type GoodsReceiptsPayload = {
  __typename?: 'GoodsReceiptsPayload';
  code?: Maybe<Scalars['String']['output']>;
  items: Array<GoodsReceipt>;
  message?: Maybe<Scalars['String']['output']>;
  success: Scalars['Boolean']['output'];
  total: Scalars['Int']['output'];
};

export type GoodsReceiptsSummary = {
  __typename?: 'GoodsReceiptsSummary';
  pendingUnits: Scalars['Int']['output'];
  /** Pendiente por facturar valorado al costo de recepción. */
  pendingValue: Scalars['String']['output'];
  posted: Scalars['Int']['output'];
  /** Costo de las recepciones registradas. */
  receivedValue: Scalars['String']['output'];
  reversed: Scalars['Int']['output'];
  total: Scalars['Int']['output'];
};

export type GoodsReceiptsSummaryPayload = {
  __typename?: 'GoodsReceiptsSummaryPayload';
  code?: Maybe<Scalars['String']['output']>;
  message?: Maybe<Scalars['String']['output']>;
  success: Scalars['Boolean']['output'];
  summary?: Maybe<GoodsReceiptsSummary>;
};

/** A table served by a tab (unificar mesas): its own table first, then the joined ones. */
export type GroupTable = {
  __typename?: 'GroupTable';
  tableId: Scalars['ID']['output'];
  tableName: Scalars['String']['output'];
};

export type IArea = {
  aId?: InputMaybe<Scalars['ID']['input']>;
  aName: Scalars['String']['input'];
  aState?: InputMaybe<Scalars['Int']['input']>;
  pId: Scalars['ID']['input'];
};

export type IAvailableProduct = {
  availableProductId?: InputMaybe<Scalars['ID']['input']>;
  createdAt?: InputMaybe<Scalars['DateTime']['input']>;
  dayAvailable?: InputMaybe<Scalars['Int']['input']>;
  endDate?: InputMaybe<Scalars['String']['input']>;
  idStore?: InputMaybe<Scalars['ID']['input']>;
  pId?: InputMaybe<Scalars['ID']['input']>;
  startDate?: InputMaybe<Scalars['String']['input']>;
  state?: InputMaybe<Scalars['Int']['input']>;
  updatedAt?: InputMaybe<Scalars['DateTime']['input']>;
};

export type IBanner = {
  bnImage?: InputMaybe<Scalars['Upload']['input']>;
  idStore?: InputMaybe<Scalars['String']['input']>;
};

export type ICatStore = {
  cName?: InputMaybe<Scalars['String']['input']>;
  cPathImage?: InputMaybe<Scalars['String']['input']>;
  cState?: InputMaybe<Scalars['Int']['input']>;
  createdAt?: InputMaybe<Scalars['DateTime']['input']>;
  csDescription?: InputMaybe<Scalars['String']['input']>;
  updatedAt?: InputMaybe<Scalars['DateTime']['input']>;
};

export type ICategories = {
  caId?: InputMaybe<Scalars['ID']['input']>;
  cpImage?: InputMaybe<Scalars['String']['input']>;
  cpName?: InputMaybe<Scalars['String']['input']>;
  cpState?: InputMaybe<Scalars['Int']['input']>;
};

export type ICity = {
  cName?: InputMaybe<Scalars['String']['input']>;
  cState?: InputMaybe<Scalars['Int']['input']>;
  ctId?: InputMaybe<Scalars['ID']['input']>;
  dId?: InputMaybe<Scalars['ID']['input']>;
};

export type IClients = {
  ClientAddress?: InputMaybe<Scalars['String']['input']>;
  ccClient?: InputMaybe<Scalars['String']['input']>;
  clState?: InputMaybe<Scalars['Int']['input']>;
  cliId?: InputMaybe<Scalars['ID']['input']>;
  clientLastName?: InputMaybe<Scalars['String']['input']>;
  clientName?: InputMaybe<Scalars['String']['input']>;
  clientNumber?: InputMaybe<Scalars['String']['input']>;
  createAt?: InputMaybe<Scalars['DateTime']['input']>;
  default?: InputMaybe<Scalars['Boolean']['input']>;
  gender?: InputMaybe<Scalars['Int']['input']>;
  idStore?: InputMaybe<Scalars['ID']['input']>;
  idUser?: InputMaybe<Scalars['ID']['input']>;
  updateAt?: InputMaybe<Scalars['DateTime']['input']>;
};

export type ICountry = {
  cCalCod?: InputMaybe<Scalars['ID']['input']>;
  cId?: InputMaybe<Scalars['ID']['input']>;
  cName: Scalars['String']['input'];
  cState?: InputMaybe<Scalars['String']['input']>;
};

export type IDeleteCountries = {
  cCalCod?: InputMaybe<Scalars['ID']['input']>;
  cId?: InputMaybe<Scalars['ID']['input']>;
  cState?: InputMaybe<Scalars['String']['input']>;
};

export type IDeleteProductFood = {
  pId?: InputMaybe<Scalars['ID']['input']>;
};

export type IDepartment = {
  cId: Scalars['ID']['input'];
  dId?: InputMaybe<Scalars['ID']['input']>;
  dName: Scalars['String']['input'];
  dState?: InputMaybe<Scalars['Int']['input']>;
};

export type IEditCountries = {
  cCalCod?: InputMaybe<Scalars['ID']['input']>;
  cId?: InputMaybe<Scalars['ID']['input']>;
  cName?: InputMaybe<Scalars['String']['input']>;
  cState?: InputMaybe<Scalars['String']['input']>;
};

export type IEditDepartments = {
  cId: Scalars['ID']['input'];
  dId?: InputMaybe<Scalars['ID']['input']>;
  dName: Scalars['String']['input'];
  dState?: InputMaybe<Scalars['Int']['input']>;
};

export type IEditMunicipalities = {
  cName?: InputMaybe<Scalars['String']['input']>;
  cState?: InputMaybe<Scalars['Int']['input']>;
  ctId?: InputMaybe<Scalars['ID']['input']>;
  dId?: InputMaybe<Scalars['ID']['input']>;
};

export type IFeature = {
  fId?: InputMaybe<Scalars['ID']['input']>;
  hpqrQuestion?: InputMaybe<Scalars['String']['input']>;
  hpqrState?: InputMaybe<Scalars['String']['input']>;
  thpId: Scalars['ID']['input'];
};

export type IFileImageProductFood = {
  image?: InputMaybe<Scalars['Upload']['input']>;
  pId?: InputMaybe<Scalars['ID']['input']>;
};

export type Iid_Sub = {
  _id?: InputMaybe<Scalars['ID']['input']>;
};

export type Iid_Sub_Items = {
  setID?: InputMaybe<Array<InputMaybe<Iid_Sub>>>;
};

export type ILineItemsExtraFinal = {
  setData?: InputMaybe<Array<InputMaybe<InputExtProductFood>>>;
};

export type ILineItemsIds = {
  idProduct?: InputMaybe<Scalars['ID']['input']>;
};

/** Defines the priority of an existing role. */
export type IParamsPriority = {
  idRole: Scalars['ID']['input'];
  priority: Scalars['Int']['input'];
};

export type IResponseData = {
  __typename?: 'IResponseData';
  ProImage?: Maybe<Scalars['String']['output']>;
  pId?: Maybe<Scalars['ID']['output']>;
};

export type IResponseMultipleTag = {
  __typename?: 'IResponseMultipleTag';
  data?: Maybe<Array<Maybe<TagsProduct>>>;
  errors?: Maybe<Array<Maybe<Errors>>>;
  message?: Maybe<Scalars['String']['output']>;
  success?: Maybe<Scalars['Boolean']['output']>;
};

export type IResponseTag = {
  __typename?: 'IResponseTag';
  data?: Maybe<TagsProduct>;
  errors?: Maybe<Array<Maybe<Errors>>>;
  message?: Maybe<Scalars['String']['output']>;
  success?: Maybe<Scalars['Boolean']['output']>;
};

/** Input required to create a custom role. */
export type IRole = {
  description?: InputMaybe<Scalars['String']['input']>;
  name: Scalars['String']['input'];
  permissions: Scalars['JSON']['input'];
  priority?: InputMaybe<Scalars['Int']['input']>;
};

export type IShoppingCart = {
  ProPrice?: InputMaybe<Scalars['Float']['input']>;
  cantProducts?: InputMaybe<Scalars['Int']['input']>;
  comments?: InputMaybe<Scalars['String']['input']>;
  createdAt?: InputMaybe<Scalars['DateTime']['input']>;
  dataExtra?: InputMaybe<Array<InputMaybe<ExtProductFoodInput>>>;
  dataOptional?: InputMaybe<Array<InputMaybe<ExtProductFoodOptionalInput>>>;
  free?: InputMaybe<Scalars['Boolean']['input']>;
  id?: InputMaybe<Scalars['ID']['input']>;
  idStore?: InputMaybe<Scalars['ID']['input']>;
  idUser?: InputMaybe<Scalars['ID']['input']>;
  pId?: InputMaybe<Scalars['ID']['input']>;
  priceProduct?: InputMaybe<Scalars['Float']['input']>;
  refCodePid?: InputMaybe<Scalars['String']['input']>;
  sState?: InputMaybe<Scalars['Int']['input']>;
  shoppingCartId?: InputMaybe<Scalars['ID']['input']>;
  shoppingCartRefCode?: InputMaybe<Scalars['String']['input']>;
  totalExtra?: InputMaybe<Scalars['Float']['input']>;
  updatedAt?: InputMaybe<Scalars['DateTime']['input']>;
};

export type IStore = {
  Image?: InputMaybe<Scalars['String']['input']>;
  ImageName?: InputMaybe<Scalars['String']['input']>;
  NitStore?: InputMaybe<Scalars['String']['input']>;
  ULocation?: InputMaybe<Scalars['String']['input']>;
  Viaprincipal?: InputMaybe<Scalars['String']['input']>;
  addressStore?: InputMaybe<Scalars['String']['input']>;
  banner?: InputMaybe<Scalars['String']['input']>;
  cId?: InputMaybe<Scalars['ID']['input']>;
  catStore?: InputMaybe<Scalars['ID']['input']>;
  createAt?: InputMaybe<Scalars['DateTime']['input']>;
  createdAt?: InputMaybe<Scalars['DateTime']['input']>;
  ctId?: InputMaybe<Scalars['ID']['input']>;
  dId?: InputMaybe<Scalars['ID']['input']>;
  description?: InputMaybe<Scalars['String']['input']>;
  documentIdentifier?: InputMaybe<Scalars['String']['input']>;
  emailStore?: InputMaybe<Scalars['String']['input']>;
  id?: InputMaybe<Scalars['ID']['input']>;
  idStore?: InputMaybe<Scalars['ID']['input']>;
  /** Datos legales de vinculación (ver IStoreLegal) */
  legal?: InputMaybe<IStoreLegal>;
  neighborhoodStore?: InputMaybe<Scalars['String']['input']>;
  secVia?: InputMaybe<Scalars['String']['input']>;
  siteWeb?: InputMaybe<Scalars['String']['input']>;
  socialRaz?: InputMaybe<Scalars['String']['input']>;
  storeName?: InputMaybe<Scalars['String']['input']>;
  storeOwner?: InputMaybe<Scalars['String']['input']>;
  storePhone?: InputMaybe<Scalars['String']['input']>;
  typeContribute?: InputMaybe<Scalars['String']['input']>;
  typeRegiments?: InputMaybe<Scalars['String']['input']>;
  uPhoNum?: InputMaybe<Scalars['String']['input']>;
  uState?: InputMaybe<Scalars['String']['input']>;
  upLat?: InputMaybe<Scalars['String']['input']>;
  upLon?: InputMaybe<Scalars['String']['input']>;
};

/** Datos legales para la vinculación del comercio (RUT / pasarela de pagos) */
export type IStoreLegal = {
  acceptFundsOrigin: Scalars['Boolean']['input'];
  acceptPrivacy: Scalars['Boolean']['input'];
  acceptTerms: Scalars['Boolean']['input'];
  businessName: Scalars['String']['input'];
  documentNumber: Scalars['String']['input'];
  /** CC | CE | PPT | PA | NIT */
  documentType: Scalars['String']['input'];
  /** D-11: responsable de impuesto al consumo. Omitido = sin declarar. Una persona jurídica no puede declarar false */
  incResponsible?: InputMaybe<Scalars['Boolean']['input']>;
  legalRepresentative?: InputMaybe<Scalars['String']['input']>;
  legalRepresentativeDocument?: InputMaybe<Scalars['String']['input']>;
  /** NATURAL | JURIDICA */
  personType: Scalars['String']['input'];
  /** Código CIIU de la actividad principal */
  primaryActivity: Scalars['String']['input'];
  /** Códigos CIIU secundarios (máximo 3) */
  secondaryActivities?: InputMaybe<Array<Scalars['String']['input']>>;
  /** RESPONSABLE_IVA | NO_RESPONSABLE_IVA | REGIMEN_SIMPLE */
  taxRegime: Scalars['String']['input'];
  /** C1: responsable de IVA. Omitido = se deriva del régimen. En REGIMEN_SIMPLE, false = solo actividades del numeral 1 del art. 908 ET */
  vatResponsible?: InputMaybe<Scalars['Boolean']['input']>;
};

/** R4.02/R4.04: cambio del perfil fiscal (solo propietario). effectiveFrom futuro = cambio programado */
export type IStoreLegalProfileUpdate = {
  /** ISO 8601; omitido = inmediato. No se acepta retroactivo */
  effectiveFrom?: InputMaybe<Scalars['String']['input']>;
  /** C3: productor de bienes exentos (art. 477 ET). Omitido = sin declarar. false = minorista: los productos exentos se venden como excluidos */
  exemptProducer?: InputMaybe<Scalars['Boolean']['input']>;
  /** Versión vigente que vio el formulario (currentVersionId). Si al guardar rige otra, se rechaza: otra sesión cambió el perfil. null = no vio ninguna; omitido = sin verificación */
  expectedVersionId?: InputMaybe<Scalars['ID']['input']>;
  /** D-11: responsable de INC. Omitido = sin declarar (se deriva del default de impuesto de la tienda) */
  incResponsible?: InputMaybe<Scalars['Boolean']['input']>;
  /** Restaurante de franquicia: IVA 19 en lugar de INC (art. 426 par. E.T.) */
  isFranchise: Scalars['Boolean']['input'];
  reason: Scalars['String']['input'];
  /** RESPONSABLE_IVA | NO_RESPONSABLE_IVA | REGIMEN_SIMPLE */
  taxRegime: Scalars['String']['input'];
  /** Nombre comercial (distinto de la razón social) */
  tradeName?: InputMaybe<Scalars['String']['input']>;
  /** C1: responsable de IVA. Omitido = sin declarar (se deriva del régimen). En REGIMEN_SIMPLE, false = solo actividades del numeral 1 del art. 908 ET */
  vatResponsible?: InputMaybe<Scalars['Boolean']['input']>;
};

export type ITag = {
  aName?: InputMaybe<Scalars['String']['input']>;
  idStore?: InputMaybe<Scalars['ID']['input']>;
  idUser?: InputMaybe<Scalars['ID']['input']>;
  nameTag?: InputMaybe<Scalars['String']['input']>;
  pId?: InputMaybe<Scalars['ID']['input']>;
  state?: InputMaybe<Scalars['Int']['input']>;
};

export type ITstoreSchedule = {
  id?: InputMaybe<Scalars['ID']['input']>;
  idStore?: InputMaybe<Scalars['ID']['input']>;
  schDay?: InputMaybe<Scalars['Int']['input']>;
  schHoEnd?: InputMaybe<Scalars['String']['input']>;
  schHoSta?: InputMaybe<Scalars['String']['input']>;
  schId?: InputMaybe<Scalars['ID']['input']>;
  schState?: InputMaybe<Scalars['Int']['input']>;
};

export type ITypeFeature = {
  thpIcon?: InputMaybe<Scalars['String']['input']>;
  thpId: Scalars['ID']['input'];
  thpName?: InputMaybe<Scalars['String']['input']>;
  thpState?: InputMaybe<Scalars['String']['input']>;
};

export type InputCatProducts = {
  ProDescription?: InputMaybe<Scalars['String']['input']>;
  ProImage?: InputMaybe<Scalars['String']['input']>;
  carProId?: InputMaybe<Scalars['ID']['input']>;
  createdAt?: InputMaybe<Scalars['DateTime']['input']>;
  idStore?: InputMaybe<Scalars['ID']['input']>;
  pName?: InputMaybe<Scalars['String']['input']>;
  pState?: InputMaybe<Scalars['Int']['input']>;
  updatedAt?: InputMaybe<Scalars['DateTime']['input']>;
};

export type InputExtProductFood = {
  createdAt?: InputMaybe<Scalars['DateTime']['input']>;
  exPid?: InputMaybe<Scalars['ID']['input']>;
  exState?: InputMaybe<Scalars['Int']['input']>;
  extraName?: InputMaybe<Scalars['String']['input']>;
  extraPrice?: InputMaybe<Scalars['Float']['input']>;
  manageStock?: InputMaybe<Scalars['Boolean']['input']>;
  pId: Scalars['ID']['input'];
  state?: InputMaybe<Scalars['Int']['input']>;
  stock?: InputMaybe<Scalars['Int']['input']>;
  updatedAt?: InputMaybe<Scalars['DateTime']['input']>;
};

export type InputExtProductFoodOptional = {
  OptionalProName?: InputMaybe<Scalars['String']['input']>;
  code?: InputMaybe<Scalars['String']['input']>;
  numbersOptionalMin?: InputMaybe<Scalars['Int']['input']>;
  numbersOptionalOnly?: InputMaybe<Scalars['Int']['input']>;
  opExPid?: InputMaybe<Scalars['ID']['input']>;
  pId?: InputMaybe<Scalars['ID']['input']>;
  required?: InputMaybe<Scalars['Int']['input']>;
  state?: InputMaybe<Scalars['Int']['input']>;
};

export type InputExtProductFoodSubOptional = {
  OptionalSubProName?: InputMaybe<Scalars['String']['input']>;
  createdAt?: InputMaybe<Scalars['DateTime']['input']>;
  exCode?: InputMaybe<Scalars['String']['input']>;
  exCodeOptionExtra?: InputMaybe<Scalars['String']['input']>;
  idStore?: InputMaybe<Scalars['ID']['input']>;
  opExPid?: InputMaybe<Scalars['ID']['input']>;
  opSubExPid?: InputMaybe<Scalars['ID']['input']>;
  pId?: InputMaybe<Scalars['ID']['input']>;
  state?: InputMaybe<Scalars['Int']['input']>;
  updatedAt?: InputMaybe<Scalars['DateTime']['input']>;
};

export type InputManageStock = {
  manageStock?: InputMaybe<Scalars['Boolean']['input']>;
  pId?: InputMaybe<Scalars['ID']['input']>;
};

export type InputProductFood = {
  ProAssurance?: InputMaybe<Scalars['String']['input']>;
  ProBarCode?: InputMaybe<Scalars['String']['input']>;
  ProDelivery?: InputMaybe<Scalars['Int']['input']>;
  ProDescription?: InputMaybe<Scalars['String']['input']>;
  ProDescuento?: InputMaybe<Scalars['Float']['input']>;
  ProHeight?: InputMaybe<Scalars['Float']['input']>;
  ProImage?: InputMaybe<Scalars['String']['input']>;
  ProLength?: InputMaybe<Scalars['String']['input']>;
  ProOutstanding?: InputMaybe<Scalars['Int']['input']>;
  ProPrice?: InputMaybe<Scalars['Float']['input']>;
  ProProtegido?: InputMaybe<Scalars['Int']['input']>;
  ProQuantity?: InputMaybe<Scalars['Int']['input']>;
  ProStar?: InputMaybe<Scalars['Int']['input']>;
  ProUniDisponibles?: InputMaybe<Scalars['String']['input']>;
  ProVoltaje?: InputMaybe<Scalars['String']['input']>;
  ProWeight?: InputMaybe<Scalars['String']['input']>;
  ProWidth?: InputMaybe<Scalars['Int']['input']>;
  ValueDelivery?: InputMaybe<Scalars['Float']['input']>;
  cId?: InputMaybe<Scalars['ID']['input']>;
  caId?: InputMaybe<Scalars['ID']['input']>;
  carProId?: InputMaybe<Scalars['ID']['input']>;
  colorId?: InputMaybe<Scalars['ID']['input']>;
  createdAt?: InputMaybe<Scalars['DateTime']['input']>;
  ctId?: InputMaybe<Scalars['ID']['input']>;
  dId?: InputMaybe<Scalars['ID']['input']>;
  fId?: InputMaybe<Scalars['ID']['input']>;
  idStore?: InputMaybe<Scalars['ID']['input']>;
  itemType?: InputMaybe<Scalars['String']['input']>;
  manageStock?: InputMaybe<Scalars['Boolean']['input']>;
  maxStock?: InputMaybe<Scalars['Int']['input']>;
  minStock?: InputMaybe<Scalars['Int']['input']>;
  pCode?: InputMaybe<Scalars['String']['input']>;
  pId?: InputMaybe<Scalars['ID']['input']>;
  pName?: InputMaybe<Scalars['String']['input']>;
  pState?: InputMaybe<Scalars['Int']['input']>;
  priceIncludesTax?: InputMaybe<Scalars['Boolean']['input']>;
  sTateLogistic?: InputMaybe<Scalars['Int']['input']>;
  sizeId?: InputMaybe<Scalars['ID']['input']>;
  stock?: InputMaybe<Scalars['Int']['input']>;
  supplyType?: InputMaybe<Scalars['String']['input']>;
  taxCode?: InputMaybe<Scalars['String']['input']>;
  updatedAt?: InputMaybe<Scalars['DateTime']['input']>;
  vat?: InputMaybe<Scalars['Float']['input']>;
};

export type InputRestockProduct = {
  pId?: InputMaybe<Scalars['ID']['input']>;
  /** Target absolute stock. Only increases are applied (RESTOCK of the delta); it never lowers existing stock. */
  stock?: InputMaybe<Scalars['Int']['input']>;
};

/** A table tab line that currently commits units of a product or extra. */
export type InventoryCommitment = {
  __typename?: 'InventoryCommitment';
  createdAt: Scalars['String']['output'];
  createdBy: Scalars['String']['output'];
  outstanding: Scalars['Int']['output'];
  quantity: Scalars['Int']['output'];
  reservationId: Scalars['ID']['output'];
  sessionId: Scalars['ID']['output'];
  tableId: Scalars['ID']['output'];
  tableName?: Maybe<Scalars['String']['output']>;
};

export type InventoryCommitmentHandler = {
  __typename?: 'InventoryCommitmentHandler';
  name?: Maybe<Scalars['String']['output']>;
  userId: Scalars['ID']['output'];
};

export type InventoryCommitmentLocation = {
  __typename?: 'InventoryCommitmentLocation';
  /** ALLOWED or DENIED for the current viewer (decided on the server on every request). */
  access: Scalars['String']['output'];
  /** ORPHAN_RESERVATION, CLOSED_TABLE_WITH_ACTIVE_RESERVATIONS, COMPLETED_SALE_WITH_ACTIVE_RESERVATIONS, INVALID_RESERVATION_REFERENCE or UNKNOWN_OWNER; null when the origin is live. */
  anomaly?: Maybe<Scalars['String']['output']>;
  detail?: Maybe<InventoryCommitmentLocationDetail>;
  key: Scalars['ID']['output'];
  outstanding: Scalars['Int']['output'];
  /** HANDLER, CREATOR, FULL_ACCESS, OTHER_HANDLER, UNKNOWN_HANDLER or ANOMALY_REVIEW (anomalous origin: full-scope review only). */
  reason: Scalars['String']['output'];
  since: Scalars['String']['output'];
  /** TABLE (open tab) or WAITLIST (POS pending sale). */
  source: Scalars['String']['output'];
};

/** Visible only when access is ALLOWED (never sent when DENIED). */
export type InventoryCommitmentLocationDetail = {
  __typename?: 'InventoryCommitmentLocationDetail';
  channel?: Maybe<Scalars['String']['output']>;
  createdAt?: Maybe<Scalars['DateTime']['output']>;
  customerName?: Maybe<Scalars['String']['output']>;
  handlers: Array<InventoryCommitmentHandler>;
  reference?: Maybe<Scalars['String']['output']>;
  sessionId: Scalars['ID']['output'];
  status?: Maybe<Scalars['String']['output']>;
  tableId?: Maybe<Scalars['ID']['output']>;
  tableName?: Maybe<Scalars['String']['output']>;
  ticket?: Maybe<Scalars['String']['output']>;
  updatedAt?: Maybe<Scalars['DateTime']['output']>;
};

export type InventoryCommitmentLocator = {
  __typename?: 'InventoryCommitmentLocator';
  available: Scalars['Int']['output'];
  deniedOutstanding: Scalars['Int']['output'];
  entries: Array<InventoryCommitmentLocation>;
  /** INCONSISTENT_RESERVED_STOCK: committed units exceed physical stock. */
  inconsistent: Scalars['Boolean']['output'];
  managed: Scalars['Boolean']['output'];
  /** Physical units / ACTIVE committed units / onHand − reserved (not clamped: negative = inconsistent). */
  onHand: Scalars['Int']['output'];
  reserved: Scalars['Int']['output'];
  totalOutstanding: Scalars['Int']['output'];
  unitId: Scalars['ID']['output'];
  unitType: Scalars['String']['output'];
  /** Full scope on tabs and waitlist (owner or read_all on both). */
  viewerHasFullAccess: Scalars['Boolean']['output'];
  viewerIsSuperAdmin: Scalars['Boolean']['output'];
};

/** What the entry form needs to offer the possible origins of the units. */
export type InventoryEntryContext = {
  __typename?: 'InventoryEntryContext';
  averageCost?: Maybe<Scalars['String']['output']>;
  /** Has an active recipe: the sale consumes its ingredients. */
  hasRecipe: Scalars['Boolean']['output'];
  lastOrigin?: Maybe<Scalars['String']['output']>;
  managed: Scalars['Boolean']['output'];
  stock: Scalars['Int']['output'];
  /** PREPARED | PURCHASED; null = not indicated yet (extras never have it). */
  supplyType?: Maybe<Scalars['String']['output']>;
  /** Units on hand whose cost is unknown. */
  uncostedUnits: Scalars['Int']['output'];
  unitId: Scalars['ID']['output'];
  unitType: Scalars['String']['output'];
};

export enum InventoryEntryOrigin {
  /** Found when counting: enters at the current average cost (surplus). */
  Count = 'COUNT',
  /** Already there when the store started: only for units without a known cost. */
  Opening = 'OPENING',
  /** Prepared by the store itself (no supplier, no debt). */
  Production = 'PRODUCTION'
}

export type InventoryOpeningLineInput = {
  unitCost: Scalars['String']['input'];
  unitId: Scalars['ID']['input'];
  unitType: Scalars['String']['input'];
};

export type InventoryOpeningPayload = {
  __typename?: 'InventoryOpeningPayload';
  code?: Maybe<Scalars['String']['output']>;
  message?: Maybe<Scalars['String']['output']>;
  replayed?: Maybe<Scalars['Boolean']['output']>;
  success: Scalars['Boolean']['output'];
  units?: Maybe<Scalars['Int']['output']>;
  value?: Maybe<Scalars['String']['output']>;
};

export type InventoryUnitInput = {
  unitId: Scalars['ID']['input'];
  unitType: Scalars['String']['input'];
};

export type InventoryValuation = {
  __typename?: 'InventoryValuation';
  averageCost?: Maybe<Scalars['String']['output']>;
  /** VALUED | PROVISIONAL (incluye recepciones sin factura). */
  costSource: Scalars['String']['output'];
  /** false = existencias sin costo: requieren apertura valorada. */
  opened: Scalars['Boolean']['output'];
  qtyOnHand: Scalars['Int']['output'];
  unitId: Scalars['ID']['output'];
  unitType: Scalars['String']['output'];
  value?: Maybe<Scalars['String']['output']>;
};

export type InventoryValuationsPayload = {
  __typename?: 'InventoryValuationsPayload';
  code?: Maybe<Scalars['String']['output']>;
  items: Array<InventoryValuation>;
  message?: Maybe<Scalars['String']['output']>;
  success: Scalars['Boolean']['output'];
};

export enum InvitationChannel {
  Email = 'EMAIL',
  Whatsapp = 'WHATSAPP'
}

export type InvitationDelivery = {
  __typename?: 'InvitationDelivery';
  channel: InvitationChannel;
  error?: Maybe<Scalars['String']['output']>;
  expiresAt: Scalars['DateTime']['output'];
  /** Enlace para compartir manualmente (solo visible para quien invita). */
  inviteUrl: Scalars['String']['output'];
  senderType: Scalars['String']['output'];
  /** SENT | FAILED */
  status: Scalars['String']['output'];
};

export type InvitationPreview = {
  __typename?: 'InvitationPreview';
  accountExists: Scalars['Boolean']['output'];
  email: Scalars['String']['output'];
  employeeName: Scalars['String']['output'];
  expiresAt: Scalars['DateTime']['output'];
  roleName: Scalars['String']['output'];
  /** La sesión activa pertenece a la cuenta invitada (aceptar sin contraseña). */
  sessionMatches: Scalars['Boolean']['output'];
  /** PENDING | SENT | FAILED | ACCEPTED | EXPIRED | INVALID */
  status: Scalars['String']['output'];
  storeName: Scalars['String']['output'];
};

/** Remitente para invitaciones por WhatsApp. */
export enum InvitationSender {
  /** WhatsApp del comercio. */
  Store = 'STORE',
  /** Mi WhatsApp (sesión personal del usuario autenticado). */
  User = 'USER'
}

export type InviteEmployeeInput = {
  channel: InvitationChannel;
  email: Scalars['String']['input'];
  idRole: Scalars['ID']['input'];
  name: Scalars['String']['input'];
  phone?: InputMaybe<Scalars['String']['input']>;
  sender?: InputMaybe<InvitationSender>;
};

export type InviteEmployeeResponse = {
  __typename?: 'InviteEmployeeResponse';
  delivery: InvitationDelivery;
  eId: Scalars['ID']['output'];
  message: Scalars['String']['output'];
  success: Scalars['Boolean']['output'];
};

export type IsStoreSchedule = {
  schData?: InputMaybe<Array<InputMaybe<ITstoreSchedule>>>;
};

/** Unificar mesas: free tables are joined; tables with a tab are merged into this one. */
export type JoinTablesInput = {
  expectedVersion?: InputMaybe<Scalars['Int']['input']>;
  /** Version of each tab being merged (sessionId → version), from the floor the user saw. */
  expectedVersions?: InputMaybe<Scalars['JSON']['input']>;
  requestKey?: InputMaybe<Scalars['String']['input']>;
  sessionId: Scalars['ID']['input'];
  tableIds: Array<Scalars['ID']['input']>;
};

export type JournalEntry = {
  __typename?: 'JournalEntry';
  accountingDate: Scalars['String']['output'];
  createdBy: Scalars['String']['output'];
  currency: Scalars['String']['output'];
  description: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  lines: Array<JournalEntryLine>;
  /** Consecutive number per store. */
  number: Scalars['Int']['output'];
  postedAt: Scalars['String']['output'];
  /** Entry this one reverses. */
  reversalOf?: Maybe<Scalars['ID']['output']>;
  /** Entry that reversed this one. */
  reversedBy?: Maybe<Scalars['ID']['output']>;
  sourceId: Scalars['String']['output'];
  /** SALE_PAYMENT | REFUND_PAYMENT | CASH_MOVEMENT | CASH_OPENING | CASH_CLOSING_VARIANCE | REVERSAL */
  sourceType: Scalars['String']['output'];
  status: Scalars['String']['output'];
  totalCredit: Scalars['String']['output'];
  totalDebit: Scalars['String']['output'];
};

export type JournalEntryLine = {
  __typename?: 'JournalEntryLine';
  accountCode: Scalars['String']['output'];
  accountId: Scalars['ID']['output'];
  accountName: Scalars['String']['output'];
  credit: Scalars['String']['output'];
  debit: Scalars['String']['output'];
  lineNo: Scalars['Int']['output'];
  memo?: Maybe<Scalars['String']['output']>;
  movementId?: Maybe<Scalars['ID']['output']>;
  paymentId?: Maybe<Scalars['ID']['output']>;
  saleId?: Maybe<Scalars['ID']['output']>;
  sessionId?: Maybe<Scalars['ID']['output']>;
};

export type LicenseCheckout = {
  __typename?: 'LicenseCheckout';
  amountCents: Scalars['Float']['output'];
  attemptId: Scalars['ID']['output'];
  currency: Scalars['String']['output'];
  expiresAt: Scalars['String']['output'];
  instructions?: Maybe<Scalars['String']['output']>;
  label: Scalars['String']['output'];
  status: Scalars['String']['output'];
  /** Payment page (Wompi). Null when the provider gives instructions instead. */
  url?: Maybe<Scalars['String']['output']>;
};

export type LicenseCheckoutAttempt = {
  __typename?: 'LicenseCheckoutAttempt';
  attemptId: Scalars['ID']['output'];
  coverageEndsAt?: Maybe<Scalars['String']['output']>;
  /** APPROVED only (else null): false when this device still blocks sales after the payment. Never offer to pay again then. */
  licenseRenewed?: Maybe<Scalars['Boolean']['output']>;
  /** Why the license was not renewed (licenseRenewed = false); also stored as the owner's lastError. */
  renewalError?: Maybe<Scalars['String']['output']>;
  /** CREATED | PENDING | APPROVED | DECLINED | ERROR | VOIDED | EXPIRED */
  status: Scalars['String']['output'];
};

export type LicensePlanPrice = {
  __typename?: 'LicensePlanPrice';
  /** Integer cents (COP). */
  amountCents: Scalars['Float']['output'];
  currency: Scalars['String']['output'];
  features: Array<Scalars['String']['output']>;
  frequency: Scalars['String']['output'];
  intervalCount: Scalars['Int']['output'];
  intervalUnit: Scalars['String']['output'];
  label: Scalars['String']['output'];
  monthlyEquivalentCents: Scalars['Float']['output'];
  planCode: Scalars['String']['output'];
  planName: Scalars['String']['output'];
  priceId: Scalars['ID']['output'];
  savingsCents?: Maybe<Scalars['Float']['output']>;
};

/** Subscription license of the active store. DISABLED: this server does not charge (development). */
export type LicenseStatus = {
  __typename?: 'LicenseStatus';
  commercialAllowed: Scalars['Boolean']['output'];
  coverageEndsAt?: Maybe<Scalars['String']['output']>;
  enrolled: Scalars['Boolean']['output'];
  entitledUntil?: Maybe<Scalars['String']['output']>;
  /** Owner only. */
  lastError?: Maybe<Scalars['String']['output']>;
  licensing: Scalars['String']['output'];
  message?: Maybe<Scalars['String']['output']>;
  /** OFF | OBSERVE | ENFORCE (local switch). */
  mode: Scalars['String']['output'];
  /** Owner only. */
  ownerEmail?: Maybe<Scalars['String']['output']>;
  planCode?: Maybe<Scalars['String']['output']>;
  /** A new sale would be rejected right now. */
  salesBlocked: Scalars['Boolean']['output'];
  /** TRIALING | ACTIVE | PAST_DUE | BLOCKED_* | LICENSE_UNVERIFIED */
  state: Scalars['String']['output'];
  trialEndsAt?: Maybe<Scalars['String']['output']>;
};

export type LineItemsIdPro = {
  idCat?: InputMaybe<Scalars['ID']['input']>;
  setData?: InputMaybe<Array<InputMaybe<ILineItemsIds>>>;
};

export type MainComputer = {
  __typename?: 'MainComputer';
  /** The device making this request is the main computer. */
  current: Scalars['Boolean']['output'];
  users: Array<PairedDeviceUser>;
};

export type ManageStockProduct = {
  __typename?: 'ManageStockProduct';
  manageStock?: Maybe<Scalars['Boolean']['output']>;
  pId?: Maybe<Scalars['ID']['output']>;
  previousStock?: Maybe<Scalars['Int']['output']>;
  stock?: Maybe<Scalars['Int']['output']>;
};

/** Fila unificada de unidades en inventario (producto o complemento). */
export type ManagedUnit = {
  __typename?: 'ManagedUnit';
  active?: Maybe<Scalars['Boolean']['output']>;
  /** max(0, stock − reservado). */
  availableStock?: Maybe<Scalars['Int']['output']>;
  id?: Maybe<Scalars['ID']['output']>;
  /** Imagen propia (ProImage o extraImage). */
  image?: Maybe<Scalars['String']['output']>;
  /** Origen de la unidad: PRODUCT o EXTRA. */
  kind?: Maybe<Scalars['String']['output']>;
  /** Mínimo propio del producto (0 = usa el umbral de stock bajo de la tienda). */
  minStock?: Maybe<Scalars['Int']['output']>;
  name?: Maybe<Scalars['String']['output']>;
  /** Complementos: pId del producto dueño. Productos: null. */
  ownerId?: Maybe<Scalars['ID']['output']>;
  /** Complementos: nombre del producto dueño (cargado por lote). */
  ownerName?: Maybe<Scalars['String']['output']>;
  price?: Maybe<Scalars['Float']['output']>;
  /** Productos: la fila completa como ProductFood (cargada por lote para la página). Complementos: null. */
  product?: Maybe<ProductFood>;
  /** Comprometido en cuentas abiertas de mesa. */
  reservedStock?: Maybe<Scalars['Int']['output']>;
  /** max(0, reservado − stock). */
  shortageStock?: Maybe<Scalars['Int']['output']>;
  stock?: Maybe<Scalars['Int']['output']>;
  /** UNMANAGED | OUT_OF_STOCK | LOW_STOCK | AVAILABLE | OVERSTOCK (misma regla que productos). */
  stockStatus?: Maybe<Scalars['String']['output']>;
  /** Última actualización del registro (ISO). */
  updatedAt?: Maybe<Scalars['String']['output']>;
};

/** Metadata de paginación (mismo contrato que productFoodsAll.pagination). */
export type ManagedUnitsPagination = {
  __typename?: 'ManagedUnitsPagination';
  currentPage?: Maybe<Scalars['Int']['output']>;
  totalPages?: Maybe<Scalars['Int']['output']>;
  totalRecords?: Maybe<Scalars['Int']['output']>;
};

export type Module = {
  __typename?: 'Module';
  mIcon?: Maybe<Scalars['String']['output']>;
  mId?: Maybe<Scalars['ID']['output']>;
  mName?: Maybe<Scalars['String']['output']>;
  mPath?: Maybe<Scalars['String']['output']>;
  mPriority?: Maybe<Scalars['Float']['output']>;
  subModules?: Maybe<Array<Maybe<SubModule>>>;
  view?: Maybe<Scalars['String']['output']>;
};

export type ModuleInput = {
  mIcon?: InputMaybe<Scalars['String']['input']>;
  mId?: InputMaybe<Scalars['ID']['input']>;
  mName?: InputMaybe<Scalars['String']['input']>;
  mPath?: InputMaybe<Scalars['String']['input']>;
  mPriority?: InputMaybe<Scalars['Float']['input']>;
  subModules?: InputMaybe<Array<InputMaybe<SubModuleInput>>>;
};

export type ModuleInputLineItem = {
  setDataModule?: InputMaybe<Array<InputMaybe<SubModuleInputLineItem>>>;
};

export type MoneyAlert = {
  __typename?: 'MoneyAlert';
  accountCode: Scalars['String']['output'];
  accountId: Scalars['ID']['output'];
  /** Débitos menos créditos de esa cuenta al corte. */
  balance: Scalars['String']['output'];
  code: MoneyAlertCode;
  message: Scalars['String']['output'];
};

/** BANK_OVERDRAWN: banco con saldo negativo. PENDING_SETTLEMENT: cobros no efectivo sin liquidar (no es saldo bancario disponible). */
export enum MoneyAlertCode {
  BankOverdrawn = 'BANK_OVERDRAWN',
  PendingSettlement = 'PENDING_SETTLEMENT'
}

export type MoveOrderBoardInput = {
  /** Orden manual: tarjeta que queda justo encima en la columna de destino (null: es la primera). */
  abovePCodeRef?: InputMaybe<Scalars['String']['input']>;
  /** Orden manual: tarjeta que queda justo debajo (null: es la última). Sin ambas: por fecha. */
  belowPCodeRef?: InputMaybe<Scalars['String']['input']>;
  expectedStatusId: Scalars['ID']['input'];
  pCodeRef: Scalars['String']['input'];
  toStatusId: Scalars['ID']['input'];
};

/** Separar: moves active lines to another table (its tab, its group's tab, or a new one). */
export type MoveTableSessionItemsInput = {
  expectedVersion?: InputMaybe<Scalars['Int']['input']>;
  itemIds: Array<Scalars['ID']['input']>;
  requestKey?: InputMaybe<Scalars['String']['input']>;
  sessionId: Scalars['ID']['input'];
  toTableId: Scalars['ID']['input'];
};

/** Municipio de Colombia con su código DIVIPOLA de 5 dígitos (formato de `ThirdPartyInput.municipalityCode`). */
export type Municipality = {
  __typename?: 'Municipality';
  code: Scalars['String']['output'];
  department: Scalars['String']['output'];
  name: Scalars['String']['output'];
};

export type Mutation = {
  __typename?: 'Mutation';
  DeleteExtFoodSubsOptional?: Maybe<Response>;
  DeleteExtProductFoodsOptional?: Maybe<Response>;
  EditTags?: Maybe<TagsProduct>;
  /** Acepta una invitación: crea la cuenta (o valida la existente) y activa el acceso. */
  acceptEmployeeInvitation: AcceptInvitationResponse;
  /** Acepta una invitación de myPendingInvitations con la sesión actual (correo verificado). */
  acceptMyInvitation: AcceptInvitationResponse;
  acknowledgeRewardsNotification: Scalars['Boolean']['output'];
  activateRewardsCampaign: RewardsCampaign;
  /** Agrega imágenes (ya optimizadas en el cliente). Límite: 8 producto, 4 complemento/categoría */
  addCatalogImages: CatalogImagesResponse;
  /** Appends a note to the sale. requestId (8-64 chars) makes a repeated submit idempotent. */
  addOrderNote: AddOrderNotePayload;
  addTableSessionItems: TableSessionResult;
  /** Physical count / waste. Below committed units requires inventory.approve; always audited. */
  adjustInventoryStock: AdjustInventoryStockResult;
  /** Agrega hasta 500 filas al borrador. Repetir un rowNumber lo reemplaza. */
  appendProductImportRows: ProductImportJobPayload;
  applySupplierAdvance: SupplierPaymentPayload;
  approveCashClose: CashSessionView;
  approvePurchaseOrder: PurchaseOrderPayload;
  /** An operator different from the requester approves and posts the credit. */
  approveRewardsCoinGrant: RewardsCoinGrant;
  /** Elimina (archiva) una categoría; sus productos no se modifican */
  archiveCategoryProduct: ResponseCategoryProduct;
  /** Archiva (nunca borra): sus documentos siguen referenciándolo. */
  archiveThirdParty: ThirdPartyPayload;
  assignPrinterRole: PrinterOverview;
  /** Hands the tab to another employee (current handler or tables.read_all). */
  assignTableSession: TableSessionResult;
  beginCashClose: CashSessionView;
  bulkUpdateProductImportRows: ProductImportJobPayload;
  /** Detiene lo que aún no se procesó; lo ya confirmado no se revierte. */
  cancelProductImport: ProductImportJobPayload;
  /** Borrador o aprobada sin recepciones. */
  cancelPurchaseOrder: PurchaseOrderPayload;
  /** Cancels an owned, unfinished report job. */
  cancelReportJob: ReportJobResponse;
  cancelSaleRefund: SaleRefundView;
  /** H5: solo el propietario cancela un cambio programado que aún no rige */
  cancelScheduledTaxProfileVersion: StoreLegalProfileUpdateResponse;
  cancelTableSession: TableSessionResult;
  cancelUnpaidSaleOrder: SaleCancellationView;
  /** Retoma la orden para este usuario (atómico: evita que dos cajeros la tomen). */
  claimPendingSale: PendingSaleResult;
  /** Cancela los trabajos pendientes de la cola del sistema de una impresora. */
  clearPrinterQueue: PrinterOverview;
  /** Cierra una orden recibida total o parcialmente (lo pendiente ya no se espera). */
  closePurchaseOrder: PurchaseOrderPayload;
  closeRewardsBudget: Scalars['Boolean']['output'];
  confirmExternalSaleCancellation: SaleCancellationView;
  confirmExternalSaleRefund: SaleRefundView;
  /** Revalida en el servidor y encola solo las filas READY. onlyValid debe ser true si quedan filas bloqueadas. */
  confirmProductImport: ProductImportJobPayload;
  /** Registra un area */
  createArea?: Maybe<Area>;
  /** Registra una ciudad sobre un departamento */
  createCity?: Maybe<City>;
  /** Registra un cliente */
  createClients?: Maybe<ResponseClient>;
  /** Registra un cliente */
  createCountry?: Maybe<Country>;
  createDashboardComponent: ResponseDashboardComponent;
  createDeliveryMethod: DeliveryMethod;
  createDeliveryTime?: Maybe<Response>;
  /** Registra un cliente */
  createDepartments?: Maybe<Department>;
  createDevicePairingCode: DevicePairingCode;
  /** Registra un createFeature */
  createFeature?: Maybe<Feature>;
  createFeatureType?: Maybe<TypeFeature>;
  /** Creates a new filter-config record. */
  createFilterConfig: FilterConfig;
  createModule?: Maybe<Response>;
  createOrder?: Maybe<OrderPapu>;
  createOrderStatusType: ResponseOrderStatusType;
  createPaymentMethod: PaymentMethod;
  /** Crea el borrador. La misma clave devuelve el mismo trabajo. */
  createProductImport: ProductImportJobPayload;
  /** Crea en borrador. idempotencyKey (8-100) hace seguro el reintento. */
  createPurchaseOrder: PurchaseOrderPayload;
  createRewardsBudget: RewardsBudget;
  /** Created as DRAFT; a different operator must activate it before it credits coins. */
  createRewardsCampaign: RewardsCampaign;
  createRewardsCatalogItem: RewardsCatalogItem;
  createRewardsChallenge: RewardsChallenge;
  createRewardsExternalCatalogItem: RewardsCatalogItem;
  /** Creates a custom role for the authenticated store. */
  createRoleMutation: CreateRoleResponse;
  createSubModule?: Maybe<Response>;
  createThirdParty: ThirdPartyPayload;
  createUser?: Maybe<User>;
  deactivateRewardsCatalogItem: Scalars['Boolean']['output'];
  deleteALogoStore?: Maybe<ResponseUploadLogo>;
  deleteCatFinalOfProducts?: Maybe<AuthPayload>;
  deleteCatOfProducts?: Maybe<AuthPayload>;
  /** Eliminación lógica (clState -1). Rechazada si el cliente tiene ventas asociadas. */
  deleteClient?: Maybe<ClientMutationResponse>;
  deleteCountries?: Maybe<Country>;
  deleteDashboardComponent: ResponseDashboardComponent;
  deleteExtraProduct?: Maybe<Response>;
  deleteModule?: Maybe<Response>;
  deleteOneBanner: RegisterBannerResponse;
  deleteOneItem?: Maybe<Response>;
  deleteOneModule?: Maybe<Scalars['Boolean']['output']>;
  deleteOneTag?: Maybe<IResponseTag>;
  deleteOrderStatusType: Scalars['Boolean']['output'];
  deletePaymentMethod: Scalars['Boolean']['output'];
  deletePendingSale: PendingSaleResult;
  /** Borra un productFoodo */
  deleteProductFoods?: Maybe<ProductFood>;
  /**
   * Permanently deletes a store/tenant: drops its schema (all tables and records)
   * and removes the store and its associated user from the public schema, so the
   * commerce can be registered again from scratch.
   *
   * Destructive and irreversible. Requires an authenticated session. If `idStore`
   * is omitted, the store bound to the current session (restaurant header) is used.
   */
  deleteStore?: Maybe<DeleteStorePayload>;
  deleteSubModule?: Maybe<Response>;
  desCategoryStore?: Maybe<Scalars['Boolean']['output']>;
  /** Disables a product and, in the same transaction, optionally writes off the stock of the product and its extras. Needs inventory.approve when units are committed in open tabs. */
  disableProductWithInventory: DisableProductInventoryResult;
  discardProductImport: ProductImportJobPayload;
  /** Desvincula el dispositivo: elimina las credenciales de este equipo y, si está conectado, también en WhatsApp. */
  disconnectWhatsappSession: WhatsappSender;
  /** Stops the first-run redirect to /setup for the whole store. */
  dismissStoreSetup: StoreSetupDismissResponse;
  editAvailableProduct?: Maybe<Scalars['Boolean']['output']>;
  editCountries?: Maybe<Country>;
  editDepartments?: Maybe<Department>;
  editExtFoodSubsOptional?: Maybe<Response>;
  /** EDITA UN EXTRAPRODUCTOPTIONAL */
  editExtProductFoodOptional?: Maybe<ExtProductFoodOptional>;
  editExtProductFoods?: Maybe<Response>;
  editExtraProductFoods?: Maybe<Response>;
  editModule?: Maybe<Module>;
  /** Edita un IMunicipalities */
  editMunicipalities?: Maybe<City>;
  /** taxCode/eaId (R5.01/R5.02): omitidos = sin cambio; null o '' = heredar. Cambiarlos exige configurar la tienda. */
  editOneCategoryProduct?: Maybe<Response>;
  /** Edita el perfil del cliente. updateAt actúa como versión para detectar conflictos. */
  editOneClient?: Maybe<ClientMutationResponse>;
  /** edita un productFoodo */
  editProductFoods?: Maybe<Response>;
  endRewardsCampaign: RewardsCampaign;
  finalizeCashClose: CashSessionView;
  generateEmployeeAccess: GeneratedEmployeeAccess;
  /** Crea como clientes los contactos elegidos (máx. 2000). Solo números presentes en la sesión; los que ya son clientes no se tocan. Requiere whatsapp:update y clients:create. */
  importStoreWhatsappContacts: WhatsappContactImportResult;
  inviteEmployee: InviteEmployeeResponse;
  /** Unificar mesas: joins free tables and merges tabs of occupied ones into this tab (stock reservations move as they are). */
  joinTables: TableSessionResult;
  /** Crea o reutiliza la sesión del alcance indicado y genera el QR. */
  linkWhatsappSession: WhatsappSender;
  loginUser?: Maybe<AuthPayload>;
  moveOrderBoardStatus: OrderBoardMovePayload;
  /** Separar: moves lines to another table's tab (opening one if it is free). */
  moveTableSessionItems: TableSessionResult;
  /** Register DeviceUser data */
  newRegisterDeviceUser?: Maybe<DeviceUserResponse>;
  newRegisterStore?: Maybe<AuthPayload>;
  openCashSession: CashSessionView;
  openInventoryValuation: InventoryOpeningPayload;
  openTableSession: TableSessionResult;
  pauseRewardsCampaign: RewardsCampaign;
  payExpense: ExpensePayload;
  paySupplier: SupplierPaymentPayload;
  printReceiptSample: PrintReceiptSampleResponse;
  printSaleTicket: PrintSaleTicketResponse;
  /** Prints the pre-bill (precuenta) of an open tab on the thermal printer. */
  printTableBill: PrintSaleTicketResponse;
  /** Prints one order of the tab (comanda) for the kitchen/bar. */
  printTableOrder: PrintSaleTicketResponse;
  printTestTicket: PrinterTestResult;
  publishRewardsChallenge: RewardsChallengeVersion;
  publishRewardsLevels: Scalars['Int']['output'];
  publishRewardsProgram: Scalars['Int']['output'];
  reactivateEmployees: EmployeesAffected;
  receiveGoods: GoodsReceiptPayload;
  reclassifyUnclassifiedCharges: JournalEntry;
  /** Recalculates a closed Bogotá month (YYYY-MM) and records any XP adjustment. */
  reconcileRewardsChallenge: RewardsChallengeProgress;
  /** Reinicia la sesión (nuevo QR si no hay credenciales guardadas). */
  reconnectWhatsappSession: WhatsappSender;
  recordCashMovement: CashMovementView;
  recordDeliveryCashPayout: CashMovementView;
  recountCashClose: CashCountView;
  /** Supervisor action for a paid cancellation stuck before its refund was linked. */
  recoverStuckSaleCancellation: SaleCancellationRecoveryResult;
  redeemEmployeeAccess: RedeemEmployeeAccessResponse;
  redeemRewardsCatalogItem: RewardsRedemption;
  refreshLicense: LicenseStatus;
  refreshPrinters: PrinterOverview;
  refreshRewardsProgress: RewardsProfile;
  registerAvailableProduct?: Maybe<ResponseAvailableProduct>;
  registerBanner: RegisterBannerResponse;
  /** Registra la nota crédito emitida para una cancelación cerrada financieramente. */
  registerCancellationCreditNote: SaleCancellationView;
  registerCategoryStore?: Maybe<CatStore>;
  registerDirectPurchase: SupplierInvoicePayload;
  registerExpense: ExpensePayload;
  /** Units that enter without a purchase: stock, cost and journal entry in one transaction. */
  registerInventoryEntry: RegisterInventoryEntryResult;
  /** Uploads a logo image for the specified store. */
  registerLogo?: Maybe<ResponseUploadLogo>;
  registerModule?: Maybe<Module>;
  registerMultipleTags?: Maybe<IResponseMultipleTag>;
  registerRewardsSyncInstallation: RewardsSyncCredential;
  registerSalesStore?: Maybe<ResponseSalesStore>;
  registerShoppingCart?: Maybe<ResponseShoppingCart>;
  registerSupplierCreditNote: SupplierCreditNotePayload;
  registerSupplierInvoice: SupplierInvoicePayload;
  registerTag?: Maybe<IResponseTag>;
  registerTagName?: Maybe<IResponseTag>;
  /** Asocia un tag existente a un producto */
  registerTagToProduct?: Maybe<ResponseProduct>;
  registerUser?: Maybe<AuthPayload>;
  /**
   * Frees the reservations of one unit held by anomalous origins (orphan, closed tab, finished order, unknown
   * owner). Requires full scope on tables and orders. dryRun (default true) only reports. Audited in the kardex.
   */
  releaseAnomalousCommitments: ReleaseAnomalousCommitmentsResult;
  removeCatalogImage: CatalogImagesResponse;
  removeEmployees: EmployeesAffected;
  /** Quita la imagen de una categoría */
  removeImageCategoryProduct: ResponseCategoryProduct;
  /** Quita la imagen de un complemento */
  removeImageExtraProduct: ResponseExtraProductImage;
  /** Elimina la impresora del sistema operativo y sus asignaciones. */
  removePrinter: PrinterOverview;
  removeProductRecipe: RecipePayload;
  /** Logically removes multiple roles. */
  removeRoles: UpdateRoleResponse;
  removeSupplierProduct: PurchaseResult;
  renamePairedDevice: Scalars['Boolean']['output'];
  reopenTableSession: TableSessionResult;
  reorderCatalogImages: CatalogImagesResponse;
  /** Updates the tab to current catalog prices (requires tables.approve; audited). */
  repriceTableSession: TableSessionResult;
  requestCancellationManualReview: SaleCancellationView;
  requestFullSaleCancellation: SaleCancellationView;
  /** Envía al correo propio un enlace para crear o cambiar la contraseña. */
  requestPasswordSetupLink: PasswordSetupLinkResponse;
  /** Validates and submits an export request (immediate or queued). */
  requestReportExport: ReportJobResponse;
  /** Requests a credit for a reviewed benefit identified by a unique business reference. */
  requestRewardsCoinGrant: RewardsCoinGrant;
  requestSaleRefund: SaleRefundView;
  requestTableBill: TableSessionResult;
  /** Reenvía la invitación; `phone` corrige el número de WhatsApp antes de enviar. */
  resendEmployeeInvitation: InvitationDelivery;
  resetConfiguration: ConfigurationResetResponse;
  resetPrinterSettings: PrinterOverview;
  resolveRewardsRedemption: RewardsRedemption;
  /** Increase a main product's stock to a target as an inventory ENTRY (RESTOCK). Never lowers existing stock. */
  restockProduct?: Maybe<ResponseManageStock>;
  /** Restaura una categoría archivada */
  restoreCategoryProduct: ResponseCategoryProduct;
  restoreThirdParty: ThirdPartyPayload;
  /** Vuelve a encolar únicamente las filas fallidas. */
  retryProductImport: ProductImportJobPayload;
  /** Retries a failed owned report job as a new request. */
  retryReportJob: ReportJobResponse;
  retryRewardsDelivery: Scalars['Boolean']['output'];
  /** Devuelve al proveedor mercancía recibida y aún no facturada (dañada o errada). */
  returnGoodsToSupplier: PurchaseReturnPayload;
  reverseCashMovement: CashMovementView;
  reverseGoodsReceipt: GoodsReceiptPayload;
  revokeEmployeeAccess: EmployeeAccessState;
  revokeEmployeeInvitation: EmployeesAffected;
  revokePairedDevice: Scalars['Boolean']['output'];
  revokeRewardsEntitlement: Scalars['Boolean']['output'];
  revokeRewardsSyncInstallation: Scalars['Boolean']['output'];
  saveCashRegister: CashRegisterView;
  /** Guarda la distribución del plano (posición, giro y sillas de cada mesa). Todas o ninguna. */
  saveFloorLayout: FloorLayoutResult;
  saveOrderWorkflow: SaveOrderWorkflowPayload;
  /** Guarda o actualiza (por id) una venta en espera. Idempotente. */
  savePendingSale: PendingSaleResult;
  savePrinterSettings: PrinterDevice;
  saveProductRecipe: RecipePayload;
  /** Programa una versión nueva del perfil tributario; cierra la vigente en esa fecha. */
  scheduleThirdPartyTaxProfile: ThirdPartyProfilesPayload;
  /** Envía la factura de la venta por WhatsApp desde Mi WhatsApp (USER) o el del comercio (STORE). */
  sendSaleReceiptWhatsapp: SendSaleReceiptWhatsappResult;
  /** Crea una campaña desde el WhatsApp del comercio con números ya validados (máx. 1000; requiere whatsapp:update). La imagen opcional se envía a todos con el mensaje como pie de foto. */
  sendStoreWhatsappCampaign: WhatsappCampaignResult;
  /** Envía un mensaje desde el WhatsApp del comercio (requiere whatsapp:update). Con imagen (JPG, PNG o WebP, máx. 5 MB) el mensaje es su pie de foto: opcional y máx. 1024 caracteres. */
  sendStoreWhatsappMessage: WhatsappSendResult;
  setCatalogImageCover: CatalogImagesResponse;
  /** Activa (1) o desactiva (0) un cliente */
  setClientStatus?: Maybe<ClientMutationResponse>;
  /** null para volver al orden automático. */
  setDefaultPrinter: PrinterOverview;
  setDevicePairingRequired: DevicePairingSettings;
  /** Sube (o reemplaza) la imagen ya recortada de una categoría */
  setImageCategoryProduct: ResponseCategoryProductImage;
  /** Sube (o reemplaza) la imagen ya recortada de un complemento guardado */
  setImageExtraProduct: ResponseExtraProductImage;
  setImageProducts?: Maybe<ResponseMessageImageProduct>;
  /** Order of a stage's board column (store setting). DATE clears nothing: manual positions return with MANUAL. */
  setOrderBoardColumnSort: OrderBoardColumnSortPayload;
  setPaymentFinancialKind: CashPaymentMethodView;
  setPendingSaleReference: PendingSaleResult;
  /** Cancela (CANCELLED) o libera (PENDING) una orden. */
  setPendingSaleStatus: PendingSaleResult;
  /** Oculta o muestra una copia de red en la lista; no la elimina del sistema. */
  setPrinterHidden: PrinterOverview;
  /** Datos de factura por proveedor/documento para las filas con stockMode PURCHASE. Cada key es única, de máximo 120 caracteres, y su proveedor debe existir y estar activo. */
  setProductImportDocuments: ProductImportJobPayload;
  /** Margen bruto objetivo del comercio (0–100) o null para quitarlo. */
  setProductImportTargetMargin: ProductImportJobPayload;
  setScheduleOpenAll?: Maybe<Response>;
  setStoreSchedule?: Maybe<ResponseScheduleStore>;
  setStoreScheduleReserve?: Maybe<Array<Maybe<StoreSchedule>>>;
  /** Stores whether the store works with recipes (shows or hides /purchases/recipes). */
  setStoreUsesRecipes: StoreSetupDismissResponse;
  /** `channel`: EMAIL (correo verificado, solo con proveedor configurado) o WHATSAPP (número registrado por el comercio). */
  startEmployeeAccessChallenge: EmployeeAccessChallenge;
  /** Starts the payment of a plan (owner). The amount always comes from billing. */
  startLicenseCheckout: LicenseCheckout;
  /** Crea varias mesas a la vez (todas o ninguna). Máximo 50. */
  storeTablesCreate?: Maybe<StoreTablesResponse>;
  submitCashCount: CashCountView;
  suspendEmployees: EmployeesAffected;
  /** Transfiere la propiedad del comercio activo a un empleado activo (solo el propietario, reautenticado). */
  transferStoreOwnership: TransferStoreOwnershipResult;
  transferTableSession: TableSessionResult;
  /** Frees a table joined to this tab (not its own table). */
  unlinkTable: TableSessionResult;
  /** Solo el propietario: borra los contadores de reintentos del empleado. */
  unlockEmployeeAccess: EmployeesAffected;
  updateAccountingMapping: Array<AccountingAccount>;
  updateAvailableProduct?: Maybe<ResponseAvailableProduct>;
  updateDashboardComponent?: Maybe<ResponseDashboardComponent>;
  updateDeliveryMethod: DeliveryMethod;
  updateEmployeeRole: EmployeeRoleUpdate;
  /** Registra un ExtProductFood */
  updateExtProductFoods?: Maybe<ExtProductFood>;
  /** Registra un ExtProductFoodOptional */
  updateExtProductOptional?: Maybe<Response>;
  /** Registra un ExtProductFoodSubOptional */
  updateExtProductSubOptional?: Maybe<ResponseExtProductFoodSubOptional>;
  /** Enable/disable inventory control for a main product. */
  updateManageStock?: Maybe<ResponseManageStock>;
  updateModuleOrder?: Maybe<UpdateModuleOrderPayload>;
  updateMultipleExtProduct?: Maybe<ResponseExtProduct>;
  updateMultipleProducts?: Maybe<Array<Maybe<ResponseProduct>>>;
  updateOrderStatusPriorities?: Maybe<OrderStatusResponse>;
  updateOrderStatusType: OrderStatusType;
  updatePaymentMethod: PaymentMethod;
  /** Actualiza la categoría (carProId) de un producto */
  updateProductCategory?: Maybe<ResponseProduct>;
  /** Registra un productFood */
  updateProductFoods?: Maybe<ResponseProduct>;
  /** Máximo 500 patches por llamada. Devuelve el trabajo con el resumen recalculado. */
  updateProductImportRows: ProductImportJobPayload;
  /** Solo en borrador: reemplaza encabezado y líneas. */
  updatePurchaseOrder: PurchaseOrderPayload;
  updateRewardsChallenge: RewardsChallenge;
  /** Updates an existing role and its permissions. */
  updateRoleMutation: UpdateRoleResponse;
  /**
   * Updates multiple role priorities atomically.
   * Priority 1 is reserved for SUPERADMIN.
   */
  updateRolesPriority: UpdateRoleResponse;
  updateSaleDeliveryStatus: SaleDelivery;
  /** Actualiza el status de un producto */
  updateStatusProduct?: Maybe<ResponseProduct>;
  /** Actualiza la información pública del comercio activo */
  updateStoreInfo?: Maybe<Response>;
  /** R4.02: solo el propietario cambia régimen, franquicia o nombre comercial; deja versión con actor y motivo */
  updateStoreLegalProfile: StoreLegalProfileUpdateResponse;
  updateStoreTable?: Maybe<TableResponse>;
  updateTableSession: TableSessionResult;
  updateThirdParty: ThirdPartyPayload;
  updatedCatWithProducts?: Maybe<AuthPayload>;
  /** Registra un catProductso */
  updatedProducts?: Maybe<ResponseCategoryProduct>;
  upsertConfiguration: ConfigurationMutationResponse;
  upsertConfigurations: ConfigurationBulkMutationResponse;
  upsertGoal?: Maybe<ResponseGoal>;
  upsertSupplierProduct: SupplierProductPayload;
  /** Valida y clasifica todas las filas sin escribir en el catálogo. Devuelve el resumen. */
  validateProductImport: ProductImportJobPayload;
  /** Supervisor: concilia la devolución no efectiva con el extracto del proveedor (otra persona que quien confirmó). */
  verifyCancellationProviderSettlement: SaleCancellationView;
  voidExpense: ExpensePayload;
  voidSupplierInvoice: SupplierInvoicePayload;
  voidSupplierPayment: SupplierPaymentPayload;
  voidTableSessionItem: TableSessionResult;
  withdrawPendingSaleCancellation: SaleCancellationView;
};


export type MutationDeleteExtFoodSubsOptionalArgs = {
  isCustomSubOpExPid?: InputMaybe<Scalars['Boolean']['input']>;
  opSubExPid?: InputMaybe<Scalars['ID']['input']>;
  state?: InputMaybe<Scalars['Int']['input']>;
};


export type MutationDeleteExtProductFoodsOptionalArgs = {
  isCustomOpExPid?: InputMaybe<Scalars['Boolean']['input']>;
  opExPid?: InputMaybe<Scalars['ID']['input']>;
  state?: InputMaybe<Scalars['Int']['input']>;
};


export type MutationEditTagsArgs = {
  input?: InputMaybe<ITag>;
};


export type MutationAcceptEmployeeInvitationArgs = {
  name?: InputMaybe<Scalars['String']['input']>;
  password?: InputMaybe<Scalars['String']['input']>;
  token: Scalars['String']['input'];
};


export type MutationAcceptMyInvitationArgs = {
  eId: Scalars['ID']['input'];
  idStore: Scalars['ID']['input'];
};


export type MutationAcknowledgeRewardsNotificationArgs = {
  id: Scalars['ID']['input'];
};


export type MutationActivateRewardsCampaignArgs = {
  id: Scalars['ID']['input'];
};


export type MutationAddCatalogImagesArgs = {
  entityId: Scalars['ID']['input'];
  entityType: CatalogImageEntity;
  images: Array<Scalars['Upload']['input']>;
};


export type MutationAddOrderNoteArgs = {
  body: Scalars['String']['input'];
  pCodeRef: Scalars['String']['input'];
  requestId: Scalars['String']['input'];
};


export type MutationAddTableSessionItemsArgs = {
  input: AddTableSessionItemsInput;
};


export type MutationAdjustInventoryStockArgs = {
  input: AdjustInventoryStockInput;
};


export type MutationAppendProductImportRowsArgs = {
  jobId: Scalars['ID']['input'];
  rows: Array<ProductImportRowInput>;
};


export type MutationApplySupplierAdvanceArgs = {
  applications: Array<PaymentApplicationInput>;
  idempotencyKey?: InputMaybe<Scalars['String']['input']>;
  paymentId: Scalars['ID']['input'];
};


export type MutationApproveCashCloseArgs = {
  input: ApproveCashCloseInput;
};


export type MutationApprovePurchaseOrderArgs = {
  id: Scalars['ID']['input'];
};


export type MutationApproveRewardsCoinGrantArgs = {
  sourceId: Scalars['String']['input'];
};


export type MutationArchiveCategoryProductArgs = {
  carProId: Scalars['ID']['input'];
};


export type MutationArchiveThirdPartyArgs = {
  id: Scalars['ID']['input'];
};


export type MutationAssignPrinterRoleArgs = {
  name?: InputMaybe<Scalars['String']['input']>;
  role: Scalars['String']['input'];
};


export type MutationAssignTableSessionArgs = {
  input: AssignTableSessionInput;
};


export type MutationBeginCashCloseArgs = {
  sessionId: Scalars['ID']['input'];
  version: Scalars['Int']['input'];
};


export type MutationBulkUpdateProductImportRowsArgs = {
  jobId: Scalars['ID']['input'];
  patch: ProductImportBulkPatch;
};


export type MutationCancelProductImportArgs = {
  jobId: Scalars['ID']['input'];
};


export type MutationCancelPurchaseOrderArgs = {
  id: Scalars['ID']['input'];
  reason: Scalars['String']['input'];
};


export type MutationCancelReportJobArgs = {
  jobId: Scalars['ID']['input'];
};


export type MutationCancelSaleRefundArgs = {
  input: CancelSaleRefundInput;
};


export type MutationCancelScheduledTaxProfileVersionArgs = {
  stpvId: Scalars['ID']['input'];
};


export type MutationCancelTableSessionArgs = {
  input: CancelTableSessionInput;
};


export type MutationCancelUnpaidSaleOrderArgs = {
  input: CancelUnpaidOrderInput;
};


export type MutationClaimPendingSaleArgs = {
  id: Scalars['ID']['input'];
};


export type MutationClearPrinterQueueArgs = {
  name: Scalars['String']['input'];
};


export type MutationClosePurchaseOrderArgs = {
  id: Scalars['ID']['input'];
  reason: Scalars['String']['input'];
};


export type MutationCloseRewardsBudgetArgs = {
  id: Scalars['ID']['input'];
};


export type MutationConfirmExternalSaleCancellationArgs = {
  input: ConfirmExternalSaleCancellationInput;
};


export type MutationConfirmExternalSaleRefundArgs = {
  input: ConfirmExternalSaleRefundInput;
};


export type MutationConfirmProductImportArgs = {
  jobId: Scalars['ID']['input'];
  onlyValid?: InputMaybe<Scalars['Boolean']['input']>;
};


export type MutationCreateAreaArgs = {
  input: IArea;
};


export type MutationCreateCityArgs = {
  input?: InputMaybe<ICity>;
};


export type MutationCreateClientsArgs = {
  input?: InputMaybe<IClients>;
};


export type MutationCreateCountryArgs = {
  input?: InputMaybe<ICountry>;
};


export type MutationCreateDashboardComponentArgs = {
  input: DashboardComponentInput;
};


export type MutationCreateDeliveryMethodArgs = {
  input: CreateDeliveryMethodInput;
};


export type MutationCreateDeliveryTimeArgs = {
  minutes: Scalars['Int']['input'];
};


export type MutationCreateDepartmentsArgs = {
  input?: InputMaybe<IDepartment>;
};


export type MutationCreateFeatureArgs = {
  input?: InputMaybe<IFeature>;
};


export type MutationCreateFeatureTypeArgs = {
  input?: InputMaybe<ITypeFeature>;
};


export type MutationCreateFilterConfigArgs = {
  input: CreateFilterConfigInput;
};


export type MutationCreateModuleArgs = {
  input?: InputMaybe<ModuleInput>;
  inputLineItemsMod?: InputMaybe<ModuleInputLineItem>;
};


export type MutationCreateOrderArgs = {
  id: Scalars['String']['input'];
  idStore: Scalars['String']['input'];
  pdpId: Scalars['String']['input'];
  totalProductsPrice: Scalars['Int']['input'];
  unidProducts: Scalars['Int']['input'];
};


export type MutationCreateOrderStatusTypeArgs = {
  data: OrderStatusTypeInput;
};


export type MutationCreatePaymentMethodArgs = {
  input: CreatePaymentMethodInput;
};


export type MutationCreateProductImportArgs = {
  fileName: Scalars['String']['input'];
  idempotencyKey: Scalars['String']['input'];
};


export type MutationCreatePurchaseOrderArgs = {
  idempotencyKey: Scalars['String']['input'];
  input: PurchaseOrderInput;
};


export type MutationCreateRewardsBudgetArgs = {
  capCoins: Scalars['Int']['input'];
  idempotencyKey: Scalars['String']['input'];
  name: Scalars['String']['input'];
  period: RewardsBudgetPeriod;
};


export type MutationCreateRewardsCampaignArgs = {
  idempotencyKey: Scalars['String']['input'];
  input: RewardsCampaignInput;
};


export type MutationCreateRewardsCatalogItemArgs = {
  cost: Scalars['Int']['input'];
  idempotencyKey: Scalars['String']['input'];
  name: Scalars['String']['input'];
};


export type MutationCreateRewardsChallengeArgs = {
  idempotencyKey: Scalars['String']['input'];
  name: Scalars['String']['input'];
  ruleJson: Scalars['String']['input'];
  xp?: InputMaybe<Scalars['Int']['input']>;
};


export type MutationCreateRewardsExternalCatalogItemArgs = {
  cost: Scalars['Int']['input'];
  idempotencyKey: Scalars['String']['input'];
  name: Scalars['String']['input'];
  providerSku: Scalars['String']['input'];
};


export type MutationCreateRoleMutationArgs = {
  input: IRole;
};


export type MutationCreateSubModuleArgs = {
  input?: InputMaybe<SubModuleInputLineItem>;
};


export type MutationCreateThirdPartyArgs = {
  input: ThirdPartyInput;
  profile?: InputMaybe<ThirdPartyTaxFlagsInput>;
};


export type MutationCreateUserArgs = {
  input: CreateUserInput;
};


export type MutationDeactivateRewardsCatalogItemArgs = {
  id: Scalars['ID']['input'];
};


export type MutationDeleteALogoStoreArgs = {
  Image?: InputMaybe<Scalars['String']['input']>;
  idStore?: InputMaybe<Scalars['ID']['input']>;
};


export type MutationDeleteCatFinalOfProductsArgs = {
  idPc?: InputMaybe<Scalars['ID']['input']>;
  withProduct?: InputMaybe<Scalars['Boolean']['input']>;
};


export type MutationDeleteCatOfProductsArgs = {
  idPc: Scalars['ID']['input'];
  pState?: InputMaybe<Scalars['Int']['input']>;
};


export type MutationDeleteClientArgs = {
  clState: Scalars['Int']['input'];
  cliId?: InputMaybe<Scalars['ID']['input']>;
};


export type MutationDeleteCountriesArgs = {
  input: IDeleteCountries;
};


export type MutationDeleteDashboardComponentArgs = {
  id: Scalars['ID']['input'];
};


export type MutationDeleteExtraProductArgs = {
  id?: InputMaybe<Scalars['ID']['input']>;
  state?: InputMaybe<Scalars['Int']['input']>;
};


export type MutationDeleteModuleArgs = {
  mId?: InputMaybe<Scalars['ID']['input']>;
};


export type MutationDeleteOneBannerArgs = {
  bnId?: InputMaybe<Scalars['ID']['input']>;
  bnImage?: InputMaybe<Scalars['String']['input']>;
  bnImageFileName?: InputMaybe<Scalars['String']['input']>;
  bnState?: InputMaybe<Scalars['Int']['input']>;
  idStore?: InputMaybe<Scalars['ID']['input']>;
};


export type MutationDeleteOneItemArgs = {
  ShoppingCart?: InputMaybe<Scalars['ID']['input']>;
  cState?: InputMaybe<Scalars['Int']['input']>;
};


export type MutationDeleteOneModuleArgs = {
  mId?: InputMaybe<Scalars['ID']['input']>;
};


export type MutationDeleteOneTagArgs = {
  nameTag?: InputMaybe<Scalars['String']['input']>;
  tgId?: InputMaybe<Scalars['ID']['input']>;
};


export type MutationDeleteOrderStatusTypeArgs = {
  idStatus: Scalars['ID']['input'];
};


export type MutationDeletePaymentMethodArgs = {
  payId: Scalars['ID']['input'];
};


export type MutationDeletePendingSaleArgs = {
  id: Scalars['ID']['input'];
};


export type MutationDeleteProductFoodsArgs = {
  input?: InputMaybe<IDeleteProductFood>;
};


export type MutationDeleteStoreArgs = {
  idStore?: InputMaybe<Scalars['ID']['input']>;
};


export type MutationDeleteSubModuleArgs = {
  smId?: InputMaybe<Scalars['ID']['input']>;
};


export type MutationDesCategoryStoreArgs = {
  cState?: InputMaybe<Scalars['Int']['input']>;
  catStore?: InputMaybe<Scalars['ID']['input']>;
};


export type MutationDisableProductWithInventoryArgs = {
  input: DisableProductInventoryInput;
};


export type MutationDiscardProductImportArgs = {
  jobId: Scalars['ID']['input'];
};


export type MutationDisconnectWhatsappSessionArgs = {
  id: Scalars['ID']['input'];
};


export type MutationEditAvailableProductArgs = {
  pId?: InputMaybe<Scalars['ID']['input']>;
};


export type MutationEditCountriesArgs = {
  input: IEditCountries;
};


export type MutationEditDepartmentsArgs = {
  input: IEditDepartments;
};


export type MutationEditExtFoodSubsOptionalArgs = {
  OptionalSubProName?: InputMaybe<Scalars['String']['input']>;
  isCustomSubOpExPid?: InputMaybe<Scalars['Boolean']['input']>;
  opSubExPid?: InputMaybe<Scalars['ID']['input']>;
  state?: InputMaybe<Scalars['Int']['input']>;
};


export type MutationEditExtProductFoodOptionalArgs = {
  input: EditExtProductFoodOptionalInput;
};


export type MutationEditExtProductFoodsArgs = {
  input: InputExtProductFood;
};


export type MutationEditExtraProductFoodsArgs = {
  exPid?: InputMaybe<Scalars['ID']['input']>;
  extraName?: InputMaybe<Scalars['String']['input']>;
  extraPrice?: InputMaybe<Scalars['Float']['input']>;
  manageStock?: InputMaybe<Scalars['Boolean']['input']>;
  state?: InputMaybe<Scalars['Int']['input']>;
  stock?: InputMaybe<Scalars['Int']['input']>;
};


export type MutationEditModuleArgs = {
  input?: InputMaybe<ModuleInput>;
};


export type MutationEditMunicipalitiesArgs = {
  input: IEditMunicipalities;
};


export type MutationEditOneCategoryProductArgs = {
  ProDescription?: InputMaybe<Scalars['String']['input']>;
  carProId: Scalars['ID']['input'];
  eaId?: InputMaybe<Scalars['ID']['input']>;
  pName: Scalars['String']['input'];
  taxCode?: InputMaybe<Scalars['String']['input']>;
};


export type MutationEditOneClientArgs = {
  input?: InputMaybe<IClients>;
};


export type MutationEditProductFoodsArgs = {
  input?: InputMaybe<InputProductFood>;
};


export type MutationEndRewardsCampaignArgs = {
  id: Scalars['ID']['input'];
};


export type MutationFinalizeCashCloseArgs = {
  input: FinalizeCashCloseInput;
};


export type MutationGenerateEmployeeAccessArgs = {
  eId: Scalars['ID']['input'];
};


export type MutationImportStoreWhatsappContactsArgs = {
  phones: Array<Scalars['String']['input']>;
};


export type MutationInviteEmployeeArgs = {
  input: InviteEmployeeInput;
};


export type MutationJoinTablesArgs = {
  input: JoinTablesInput;
};


export type MutationLinkWhatsappSessionArgs = {
  scope: WhatsappSessionScope;
};


export type MutationLoginUserArgs = {
  idBrowser?: InputMaybe<Scalars['String']['input']>;
  uEmail: Scalars['String']['input'];
  uPassword: Scalars['String']['input'];
};


export type MutationMoveOrderBoardStatusArgs = {
  input: MoveOrderBoardInput;
};


export type MutationMoveTableSessionItemsArgs = {
  input: MoveTableSessionItemsInput;
};


export type MutationNewRegisterDeviceUserArgs = {
  input?: InputMaybe<DeviceUserInput>;
};


export type MutationNewRegisterStoreArgs = {
  input?: InputMaybe<IStore>;
};


export type MutationOpenCashSessionArgs = {
  input: OpenCashSessionInput;
};


export type MutationOpenInventoryValuationArgs = {
  idempotencyKey: Scalars['String']['input'];
  lines: Array<InventoryOpeningLineInput>;
};


export type MutationOpenTableSessionArgs = {
  input: OpenTableSessionInput;
};


export type MutationPauseRewardsCampaignArgs = {
  id: Scalars['ID']['input'];
};


export type MutationPayExpenseArgs = {
  expenseId: Scalars['ID']['input'];
  idempotencyKey: Scalars['String']['input'];
  input: ExpensePaymentInput;
};


export type MutationPaySupplierArgs = {
  idempotencyKey: Scalars['String']['input'];
  input: SupplierPaymentInput;
};


export type MutationPrintReceiptSampleArgs = {
  printer: Scalars['String']['input'];
};


export type MutationPrintSaleTicketArgs = {
  saleId: Scalars['ID']['input'];
};


export type MutationPrintTableBillArgs = {
  sessionId: Scalars['ID']['input'];
};


export type MutationPrintTableOrderArgs = {
  orderNumber: Scalars['Int']['input'];
  sessionId: Scalars['ID']['input'];
};


export type MutationPrintTestTicketArgs = {
  name: Scalars['String']['input'];
};


export type MutationPublishRewardsChallengeArgs = {
  expectedRevision: Scalars['Int']['input'];
  id: Scalars['ID']['input'];
  idempotencyKey: Scalars['String']['input'];
};


export type MutationPublishRewardsLevelsArgs = {
  expectedVersion: Scalars['Int']['input'];
  idempotencyKey: Scalars['String']['input'];
  levels: Array<RewardsLevelInput>;
};


export type MutationPublishRewardsProgramArgs = {
  definitionJson: Scalars['String']['input'];
  expectedVersion: Scalars['Int']['input'];
  idempotencyKey: Scalars['String']['input'];
};


export type MutationReactivateEmployeesArgs = {
  eIds: Array<Scalars['ID']['input']>;
};


export type MutationReceiveGoodsArgs = {
  idempotencyKey: Scalars['String']['input'];
  input: GoodsReceiptInput;
};


export type MutationReclassifyUnclassifiedChargesArgs = {
  input: ReclassifyUnclassifiedChargesInput;
};


export type MutationReconcileRewardsChallengeArgs = {
  id: Scalars['ID']['input'];
  month: Scalars['String']['input'];
};


export type MutationReconnectWhatsappSessionArgs = {
  id: Scalars['ID']['input'];
};


export type MutationRecordCashMovementArgs = {
  input: RecordCashMovementInput;
};


export type MutationRecordDeliveryCashPayoutArgs = {
  input: DeliveryCashPayoutInput;
};


export type MutationRecountCashCloseArgs = {
  input: RecountCashCloseInput;
};


export type MutationRecoverStuckSaleCancellationArgs = {
  input: RecoverStuckSaleCancellationInput;
};


export type MutationRedeemEmployeeAccessArgs = {
  input: RedeemEmployeeAccessInput;
};


export type MutationRedeemRewardsCatalogItemArgs = {
  idempotencyKey: Scalars['String']['input'];
  rewardId: Scalars['ID']['input'];
};


export type MutationRegisterAvailableProductArgs = {
  input?: InputMaybe<Array<InputMaybe<IAvailableProduct>>>;
};


export type MutationRegisterBannerArgs = {
  input?: InputMaybe<IBanner>;
};


export type MutationRegisterCancellationCreditNoteArgs = {
  input: RegisterCancellationCreditNoteInput;
};


export type MutationRegisterCategoryStoreArgs = {
  input?: InputMaybe<ICatStore>;
};


export type MutationRegisterDirectPurchaseArgs = {
  idempotencyKey: Scalars['String']['input'];
  input: DirectPurchaseInput;
};


export type MutationRegisterExpenseArgs = {
  idempotencyKey: Scalars['String']['input'];
  input: ExpenseInput;
};


export type MutationRegisterInventoryEntryArgs = {
  input: RegisterInventoryEntryInput;
};


export type MutationRegisterLogoArgs = {
  idStore?: InputMaybe<Scalars['ID']['input']>;
  logo?: InputMaybe<Scalars['Upload']['input']>;
};


export type MutationRegisterModuleArgs = {
  input?: InputMaybe<ModuleInput>;
  inputLineItemsMod?: InputMaybe<ModuleInputLineItem>;
};


export type MutationRegisterMultipleTagsArgs = {
  input: Array<InputMaybe<Scalars['String']['input']>>;
};


export type MutationRegisterRewardsSyncInstallationArgs = {
  label: Scalars['String']['input'];
};


export type MutationRegisterSalesStoreArgs = {
  cashSessionId?: InputMaybe<Scalars['ID']['input']>;
  change?: InputMaybe<Scalars['Float']['input']>;
  delivery?: InputMaybe<QuoteSaleDeliveryInput>;
  discount?: InputMaybe<DiscountInput>;
  expectedCheckoutTotal?: InputMaybe<Scalars['String']['input']>;
  expectedTableSessionVersion?: InputMaybe<Scalars['Int']['input']>;
  id?: InputMaybe<Scalars['ID']['input']>;
  idStore?: InputMaybe<Scalars['ID']['input']>;
  idSubArray?: InputMaybe<Iid_Sub_Items>;
  input?: InputMaybe<Array<InputMaybe<IShoppingCart>>>;
  pCodeRef?: InputMaybe<Scalars['String']['input']>;
  payId?: InputMaybe<Scalars['ID']['input']>;
  paymentInput?: InputMaybe<SalePaymentInput>;
  paymentInputs?: InputMaybe<Array<SalePaymentInput>>;
  pendingSaleId?: InputMaybe<Scalars['ID']['input']>;
  pickUp?: InputMaybe<Scalars['Int']['input']>;
  shoppingCartRefCode?: InputMaybe<Scalars['String']['input']>;
  tableId?: InputMaybe<Scalars['ID']['input']>;
  tableSessionId?: InputMaybe<Scalars['ID']['input']>;
  tip?: InputMaybe<Scalars['Float']['input']>;
  totalProductsPrice?: InputMaybe<Scalars['Float']['input']>;
  valueDelivery?: InputMaybe<Scalars['Float']['input']>;
};


export type MutationRegisterShoppingCartArgs = {
  idSubArray?: InputMaybe<Iid_Sub_Items>;
  input?: InputMaybe<IShoppingCart>;
};


export type MutationRegisterSupplierCreditNoteArgs = {
  idempotencyKey: Scalars['String']['input'];
  input: SupplierCreditNoteInput;
};


export type MutationRegisterSupplierInvoiceArgs = {
  idempotencyKey: Scalars['String']['input'];
  input: SupplierInvoiceInput;
};


export type MutationRegisterTagArgs = {
  input?: InputMaybe<ITag>;
};


export type MutationRegisterTagNameArgs = {
  name?: InputMaybe<Scalars['String']['input']>;
};


export type MutationRegisterTagToProductArgs = {
  pId: Scalars['ID']['input'];
  tgId: Scalars['ID']['input'];
};


export type MutationRegisterUserArgs = {
  email: Scalars['String']['input'];
  name: Scalars['String']['input'];
  password: Scalars['String']['input'];
};


export type MutationReleaseAnomalousCommitmentsArgs = {
  input: ReleaseAnomalousCommitmentsInput;
};


export type MutationRemoveCatalogImageArgs = {
  entityId: Scalars['ID']['input'];
  entityType: CatalogImageEntity;
  imageId: Scalars['ID']['input'];
};


export type MutationRemoveEmployeesArgs = {
  eIds: Array<Scalars['ID']['input']>;
};


export type MutationRemoveImageCategoryProductArgs = {
  carProId: Scalars['ID']['input'];
};


export type MutationRemoveImageExtraProductArgs = {
  exPid: Scalars['ID']['input'];
};


export type MutationRemovePrinterArgs = {
  name: Scalars['String']['input'];
};


export type MutationRemoveProductRecipeArgs = {
  productId: Scalars['ID']['input'];
};


export type MutationRemoveRolesArgs = {
  roleIds: Array<Scalars['ID']['input']>;
};


export type MutationRemoveSupplierProductArgs = {
  id: Scalars['ID']['input'];
};


export type MutationRenamePairedDeviceArgs = {
  id: Scalars['ID']['input'];
  name: Scalars['String']['input'];
};


export type MutationReopenTableSessionArgs = {
  input: TableSessionVersionInput;
};


export type MutationReorderCatalogImagesArgs = {
  entityId: Scalars['ID']['input'];
  entityType: CatalogImageEntity;
  imageIds: Array<Scalars['ID']['input']>;
};


export type MutationRepriceTableSessionArgs = {
  input: TableSessionVersionInput;
};


export type MutationRequestCancellationManualReviewArgs = {
  input: RequestCancellationManualReviewInput;
};


export type MutationRequestFullSaleCancellationArgs = {
  input: RequestFullSaleCancellationInput;
};


export type MutationRequestReportExportArgs = {
  input: ReportExportInput;
};


export type MutationRequestRewardsCoinGrantArgs = {
  amount: Scalars['Int']['input'];
  reason: Scalars['String']['input'];
  sourceId: Scalars['String']['input'];
};


export type MutationRequestSaleRefundArgs = {
  input: RequestSaleRefundInput;
};


export type MutationRequestTableBillArgs = {
  input: TableSessionVersionInput;
};


export type MutationResendEmployeeInvitationArgs = {
  channel: InvitationChannel;
  eId: Scalars['ID']['input'];
  phone?: InputMaybe<Scalars['String']['input']>;
  sender?: InputMaybe<InvitationSender>;
};


export type MutationResetConfigurationArgs = {
  componentName: Scalars['String']['input'];
  key: Scalars['String']['input'];
  scope: ConfigurationScope;
};


export type MutationResetPrinterSettingsArgs = {
  name: Scalars['String']['input'];
};


export type MutationResolveRewardsRedemptionArgs = {
  id: Scalars['ID']['input'];
  outcome: RewardsRedemptionOutcome;
  reference: Scalars['String']['input'];
};


export type MutationRestockProductArgs = {
  input?: InputMaybe<InputRestockProduct>;
};


export type MutationRestoreCategoryProductArgs = {
  carProId: Scalars['ID']['input'];
};


export type MutationRestoreThirdPartyArgs = {
  id: Scalars['ID']['input'];
};


export type MutationRetryProductImportArgs = {
  jobId: Scalars['ID']['input'];
};


export type MutationRetryReportJobArgs = {
  jobId: Scalars['ID']['input'];
};


export type MutationRetryRewardsDeliveryArgs = {
  redemptionId: Scalars['ID']['input'];
};


export type MutationReturnGoodsToSupplierArgs = {
  idempotencyKey: Scalars['String']['input'];
  qty: Scalars['Int']['input'];
  reason: Scalars['String']['input'];
  receiptLineId: Scalars['ID']['input'];
};


export type MutationReverseCashMovementArgs = {
  input: ReverseCashMovementInput;
};


export type MutationReverseGoodsReceiptArgs = {
  id: Scalars['ID']['input'];
  reason: Scalars['String']['input'];
};


export type MutationRevokeEmployeeAccessArgs = {
  codeId: Scalars['ID']['input'];
};


export type MutationRevokeEmployeeInvitationArgs = {
  eId: Scalars['ID']['input'];
};


export type MutationRevokePairedDeviceArgs = {
  id: Scalars['ID']['input'];
};


export type MutationRevokeRewardsEntitlementArgs = {
  featureKey: Scalars['String']['input'];
  reason: Scalars['String']['input'];
};


export type MutationRevokeRewardsSyncInstallationArgs = {
  installationId: Scalars['ID']['input'];
};


export type MutationSaveCashRegisterArgs = {
  input: CashRegisterInput;
};


export type MutationSaveFloorLayoutArgs = {
  tables: Array<FloorLayoutInput>;
};


export type MutationSaveOrderWorkflowArgs = {
  input: SaveOrderWorkflowInput;
};


export type MutationSavePendingSaleArgs = {
  input: PendingSaleInput;
};


export type MutationSavePrinterSettingsArgs = {
  input: PrinterSettingsInput;
};


export type MutationSaveProductRecipeArgs = {
  lines: Array<RecipeLineInput>;
  productId: Scalars['ID']['input'];
};


export type MutationScheduleThirdPartyTaxProfileArgs = {
  input: ThirdPartyTaxProfileInput;
  thirdPartyId: Scalars['ID']['input'];
};


export type MutationSendSaleReceiptWhatsappArgs = {
  phone: Scalars['String']['input'];
  saleId: Scalars['ID']['input'];
  sender: InvitationSender;
};


export type MutationSendStoreWhatsappCampaignArgs = {
  image?: InputMaybe<Scalars['Upload']['input']>;
  message: Scalars['String']['input'];
  name?: InputMaybe<Scalars['String']['input']>;
  phones: Array<Scalars['String']['input']>;
};


export type MutationSendStoreWhatsappMessageArgs = {
  image?: InputMaybe<Scalars['Upload']['input']>;
  message: Scalars['String']['input'];
  phone: Scalars['String']['input'];
};


export type MutationSetCatalogImageCoverArgs = {
  entityId: Scalars['ID']['input'];
  entityType: CatalogImageEntity;
  imageId: Scalars['ID']['input'];
};


export type MutationSetClientStatusArgs = {
  clState: Scalars['Int']['input'];
  cliId: Scalars['ID']['input'];
};


export type MutationSetDefaultPrinterArgs = {
  name?: InputMaybe<Scalars['String']['input']>;
};


export type MutationSetDevicePairingRequiredArgs = {
  required: Scalars['Boolean']['input'];
};


export type MutationSetImageCategoryProductArgs = {
  input: SetImageCategoryProductInput;
};


export type MutationSetImageExtraProductArgs = {
  input: SetImageExtraProductInput;
};


export type MutationSetImageProductsArgs = {
  input?: InputMaybe<IFileImageProductFood>;
};


export type MutationSetOrderBoardColumnSortArgs = {
  idStatus: Scalars['ID']['input'];
  sortMode: OrderBoardSortMode;
};


export type MutationSetPaymentFinancialKindArgs = {
  financialKind: FinancialPaymentKind;
  payId: Scalars['ID']['input'];
};


export type MutationSetPendingSaleReferenceArgs = {
  id: Scalars['ID']['input'];
  reference?: InputMaybe<Scalars['String']['input']>;
};


export type MutationSetPendingSaleStatusArgs = {
  id: Scalars['ID']['input'];
  status: Scalars['String']['input'];
};


export type MutationSetPrinterHiddenArgs = {
  hidden: Scalars['Boolean']['input'];
  name: Scalars['String']['input'];
};


export type MutationSetProductImportDocumentsArgs = {
  documents: Array<ProductImportDocumentInput>;
  jobId: Scalars['ID']['input'];
};


export type MutationSetProductImportTargetMarginArgs = {
  percent?: InputMaybe<Scalars['String']['input']>;
};


export type MutationSetScheduleOpenAllArgs = {
  scheduleOpenAll: Scalars['Boolean']['input'];
};


export type MutationSetStoreScheduleArgs = {
  input: ITstoreSchedule;
};


export type MutationSetStoreScheduleReserveArgs = {
  input: IsStoreSchedule;
};


export type MutationSetStoreUsesRecipesArgs = {
  value: Scalars['Boolean']['input'];
};


export type MutationStartEmployeeAccessChallengeArgs = {
  channel?: InputMaybe<EmployeeAccessChallengeChannel>;
  claim?: InputMaybe<Scalars['String']['input']>;
  token: Scalars['String']['input'];
};


export type MutationStartLicenseCheckoutArgs = {
  idempotencyKey: Scalars['String']['input'];
  priceId: Scalars['ID']['input'];
};


export type MutationStoreTablesCreateArgs = {
  tables: Array<StoreTableDraftInput>;
};


export type MutationSubmitCashCountArgs = {
  input: SubmitCashCountInput;
};


export type MutationSuspendEmployeesArgs = {
  eIds: Array<Scalars['ID']['input']>;
};


export type MutationTransferStoreOwnershipArgs = {
  input: TransferStoreOwnershipInput;
};


export type MutationTransferTableSessionArgs = {
  input: TransferTableSessionInput;
};


export type MutationUnlinkTableArgs = {
  input: UnlinkTableInput;
};


export type MutationUnlockEmployeeAccessArgs = {
  eId: Scalars['ID']['input'];
};


export type MutationUpdateAccountingMappingArgs = {
  input: UpdateAccountingMappingInput;
};


export type MutationUpdateAvailableProductArgs = {
  input?: InputMaybe<Array<InputMaybe<IAvailableProduct>>>;
  pId?: InputMaybe<Scalars['ID']['input']>;
};


export type MutationUpdateDashboardComponentArgs = {
  input?: InputMaybe<Array<InputMaybe<DashboardComponentUpdateInput>>>;
};


export type MutationUpdateDeliveryMethodArgs = {
  expectedRevision: Scalars['Int']['input'];
  id: Scalars['ID']['input'];
  input: UpdateDeliveryMethodInput;
};


export type MutationUpdateEmployeeRoleArgs = {
  eId: Scalars['ID']['input'];
  idRole: Scalars['ID']['input'];
};


export type MutationUpdateExtProductFoodsArgs = {
  input?: InputMaybe<InputExtProductFood>;
};


export type MutationUpdateExtProductOptionalArgs = {
  input?: InputMaybe<InputExtProductFoodOptional>;
};


export type MutationUpdateExtProductSubOptionalArgs = {
  input?: InputMaybe<InputExtProductFoodSubOptional>;
};


export type MutationUpdateManageStockArgs = {
  input?: InputMaybe<InputManageStock>;
};


export type MutationUpdateModuleOrderArgs = {
  input: Array<InputMaybe<UpdateModuleOrderInput>>;
};


export type MutationUpdateMultipleExtProductArgs = {
  inputLineItems?: InputMaybe<ILineItemsExtraFinal>;
};


export type MutationUpdateMultipleProductsArgs = {
  input?: InputMaybe<Array<InputMaybe<InputProductFood>>>;
};


export type MutationUpdateOrderStatusPrioritiesArgs = {
  data: Array<OrderStatusPriorityInput>;
};


export type MutationUpdateOrderStatusTypeArgs = {
  data: UpdateOrderStatusTypeInput;
};


export type MutationUpdatePaymentMethodArgs = {
  input: UpdatePaymentMethodInput;
  payId: Scalars['ID']['input'];
};


export type MutationUpdateProductCategoryArgs = {
  carProId: Scalars['ID']['input'];
  pId: Scalars['ID']['input'];
};


export type MutationUpdateProductFoodsArgs = {
  input?: InputMaybe<InputProductFood>;
};


export type MutationUpdateProductImportRowsArgs = {
  jobId: Scalars['ID']['input'];
  patches: Array<ProductImportRowPatch>;
};


export type MutationUpdatePurchaseOrderArgs = {
  id: Scalars['ID']['input'];
  input: PurchaseOrderInput;
};


export type MutationUpdateRewardsChallengeArgs = {
  expectedRevision: Scalars['Int']['input'];
  id: Scalars['ID']['input'];
  name: Scalars['String']['input'];
  ruleJson: Scalars['String']['input'];
  xp?: InputMaybe<Scalars['Int']['input']>;
};


export type MutationUpdateRoleMutationArgs = {
  idRole: Scalars['ID']['input'];
  input: UpdateRoleInput;
};


export type MutationUpdateRolesPriorityArgs = {
  roles: Array<IParamsPriority>;
};


export type MutationUpdateSaleDeliveryStatusArgs = {
  expected: DeliveryStatus;
  next: DeliveryStatus;
  saleReference: Scalars['String']['input'];
};


export type MutationUpdateStatusProductArgs = {
  pId: Scalars['ID']['input'];
  pState?: InputMaybe<Scalars['Int']['input']>;
};


export type MutationUpdateStoreInfoArgs = {
  input: StoreInfoInput;
};


export type MutationUpdateStoreLegalProfileArgs = {
  input: IStoreLegalProfileUpdate;
};


export type MutationUpdateStoreTableArgs = {
  active?: InputMaybe<Scalars['Boolean']['input']>;
  seats?: InputMaybe<Scalars['Int']['input']>;
  section?: InputMaybe<Scalars['String']['input']>;
  tableId: Scalars['ID']['input'];
  tableName?: InputMaybe<Scalars['String']['input']>;
  tableState?: InputMaybe<Scalars['Int']['input']>;
};


export type MutationUpdateTableSessionArgs = {
  input: UpdateTableSessionInput;
};


export type MutationUpdateThirdPartyArgs = {
  id: Scalars['ID']['input'];
  input: ThirdPartyInput;
};


export type MutationUpdatedCatWithProductsArgs = {
  input?: InputMaybe<LineItemsIdPro>;
};


export type MutationUpdatedProductsArgs = {
  input?: InputMaybe<InputCatProducts>;
};


export type MutationUpsertConfigurationArgs = {
  input: UpsertConfigurationInput;
};


export type MutationUpsertConfigurationsArgs = {
  inputs: Array<ConfigurationBulkItemInput>;
};


export type MutationUpsertGoalArgs = {
  input: CreateGoalInput;
};


export type MutationUpsertSupplierProductArgs = {
  input: SupplierProductInput;
};


export type MutationValidateProductImportArgs = {
  jobId: Scalars['ID']['input'];
};


export type MutationVerifyCancellationProviderSettlementArgs = {
  input: VerifyCancellationProviderSettlementInput;
};


export type MutationVoidExpenseArgs = {
  id: Scalars['ID']['input'];
  reason: Scalars['String']['input'];
};


export type MutationVoidSupplierInvoiceArgs = {
  id: Scalars['ID']['input'];
  reason: Scalars['String']['input'];
};


export type MutationVoidSupplierPaymentArgs = {
  id: Scalars['ID']['input'];
  reason: Scalars['String']['input'];
};


export type MutationVoidTableSessionItemArgs = {
  input: VoidTableSessionItemInput;
};


export type MutationWithdrawPendingSaleCancellationArgs = {
  input: WithdrawPendingSaleCancellationInput;
};

/** Permisos efectivos del usuario en el comercio activo. */
export type MyAccess = {
  __typename?: 'MyAccess';
  idStore: Scalars['ID']['output'];
  isOwner: Scalars['Boolean']['output'];
  permissions: Scalars['JSON']['output'];
  role?: Maybe<AccessRole>;
};

/** Invitación dirigida a la cuenta en sesión (correo verificado). */
export type MyPendingInvitation = {
  __typename?: 'MyPendingInvitation';
  eId: Scalars['ID']['output'];
  employeeName: Scalars['String']['output'];
  expiresAt: Scalars['DateTime']['output'];
  idStore: Scalars['ID']['output'];
  roleName: Scalars['String']['output'];
  storeName: Scalars['String']['output'];
};

/** Página de invitaciones pendientes para el correo verificado de la sesión. */
export type MyPendingInvitationsPage = {
  __typename?: 'MyPendingInvitationsPage';
  items: Array<MyPendingInvitation>;
  nextPage?: Maybe<Scalars['Int']['output']>;
};

export type MyStore = {
  __typename?: 'MyStore';
  idStore: Scalars['ID']['output'];
  isOwner: Scalars['Boolean']['output'];
  roleName?: Maybe<Scalars['String']['output']>;
  storeName: Scalars['String']['output'];
};

/** Datos necesarios para abrir una sesión de caja. */
export type OpenCashSessionInput = {
  details: Array<CashDenominationInput>;
  idempotencyKey: Scalars['String']['input'];
  notes?: InputMaybe<Scalars['String']['input']>;
  previousSessionId?: InputMaybe<Scalars['ID']['input']>;
  reference?: InputMaybe<Scalars['String']['input']>;
  registerId: Scalars['ID']['input'];
  /**
   * Medios de pago que estarán habilitados
   * durante esta sesión de caja.
   *
   * Se validan contra el catálogo financiero
   * y se guardan en cash_session_payment_policy.
   */
  selectedPaymentMethodIds: Array<Scalars['ID']['input']>;
  source: CashOpeningSource;
};

export type OpenTableSessionInput = {
  clientId?: InputMaybe<Scalars['ID']['input']>;
  guests?: InputMaybe<Scalars['Int']['input']>;
  note?: InputMaybe<Scalars['String']['input']>;
  requestKey?: InputMaybe<Scalars['String']['input']>;
  tableId: Scalars['ID']['input'];
};

/**
 * Política de una operación raíz (mismo contrato que aplica el backend).
 * kind: public | authenticated | account | member | permission | owner | deny.
 * anyOf: permisos "vista.acción" (basta uno) cuando kind = permission.
 */
export type OperationPolicyView = {
  __typename?: 'OperationPolicyView';
  anyOf: Array<Scalars['String']['output']>;
  kind: Scalars['String']['output'];
  name: Scalars['String']['output'];
  type: Scalars['String']['output'];
};

/** Who moved the order, resolved against the store today (a person can be owner and employee). */
export type OrderBoardActor = {
  __typename?: 'OrderBoardActor';
  /** Present only when the reader has employees.read and the profile is still openable. */
  employeeId?: Maybe<Scalars['ID']['output']>;
  /** Null when the user has never been an employee of this store (or the match is ambiguous). */
  employment?: Maybe<BoardActorEmployment>;
  isOwner: Scalars['Boolean']['output'];
};

/** Board column and its rules, in display order. */
export type OrderBoardColumn = {
  __typename?: 'OrderBoardColumn';
  /** Cards can be dropped here (dropping on RECHAZADA starts its cancellation flow). */
  acceptsDrop: Scalars['Boolean']['output'];
  /** Internal columns a card can move to from here; null when the workflow is off. */
  allowedTargets?: Maybe<Array<Scalars['ID']['output']>>;
  backgroundColor?: Maybe<Scalars['String']['output']>;
  /** FINANCIAL columns move money and accounting (CONCLUIDA, RECHAZADA, DEVUELTAS); INTERNAL ones are the store flow. */
  category: OrderStatusCategory;
  color?: Maybe<Scalars['String']['output']>;
  description?: Maybe<Scalars['String']['output']>;
  id: Scalars['ID']['output'];
  /** Cards of this column can be dragged. */
  itemsDraggable: Scalars['Boolean']['output'];
  kind: OrderBoardColumnKind;
  /** Final status in the store workflow. */
  locked: Scalars['Boolean']['output'];
  /** Order of the column's cards: MANUAL (as people place them; unplaced by date) or DATE (newest first). */
  sortMode: OrderBoardSortMode;
  /** order_status_types.state for STATUS columns. */
  state?: Maybe<Scalars['Int']['output']>;
  title: Scalars['String']['output'];
  /** Semantic tone for derived columns: danger | warning | neutral. */
  tone?: Maybe<Scalars['String']['output']>;
};

export enum OrderBoardColumnKind {
  /** Computed by the backend from the financial state; not a status and not writable. */
  Derived = 'DERIVED',
  /** An order status (order_status_types). */
  Status = 'STATUS'
}

export type OrderBoardColumnSortPayload = {
  __typename?: 'OrderBoardColumnSortPayload';
  code?: Maybe<Scalars['String']['output']>;
  message: Scalars['String']['output'];
  success: Scalars['Boolean']['output'];
};

/** One persisted board movement. Historical names can be null when a status was deleted. */
export type OrderBoardHistoryItem = {
  __typename?: 'OrderBoardHistoryItem';
  actor?: Maybe<OrderBoardActor>;
  createdAt: Scalars['String']['output'];
  fromStatusBackgroundColor?: Maybe<Scalars['String']['output']>;
  /** Colors configured today for the status type; null if it no longer exists. */
  fromStatusColor?: Maybe<Scalars['String']['output']>;
  fromStatusId: Scalars['ID']['output'];
  fromStatusName?: Maybe<Scalars['String']['output']>;
  id: Scalars['ID']['output'];
  idStore: Scalars['ID']['output'];
  movedBy: Scalars['ID']['output'];
  movedByName?: Maybe<Scalars['String']['output']>;
  pCodeRef: Scalars['String']['output'];
  stPId: Scalars['ID']['output'];
  toStatusBackgroundColor?: Maybe<Scalars['String']['output']>;
  toStatusColor?: Maybe<Scalars['String']['output']>;
  toStatusId: Scalars['ID']['output'];
  toStatusName?: Maybe<Scalars['String']['output']>;
};

export type OrderBoardHistoryPage = {
  __typename?: 'OrderBoardHistoryPage';
  currentPage: Scalars['Int']['output'];
  hasMore: Scalars['Boolean']['output'];
  items: Array<OrderBoardHistoryItem>;
  pCodeRef: Scalars['String']['output'];
  pageSize: Scalars['Int']['output'];
  totalPages: Scalars['Int']['output'];
  totalRecords: Scalars['Int']['output'];
};

export type OrderBoardHistoryPayload = {
  __typename?: 'OrderBoardHistoryPayload';
  code?: Maybe<Scalars['String']['output']>;
  data?: Maybe<OrderBoardHistoryPage>;
  message: Scalars['String']['output'];
  success: Scalars['Boolean']['output'];
};

export type OrderBoardMovePayload = {
  __typename?: 'OrderBoardMovePayload';
  code?: Maybe<Scalars['String']['output']>;
  data?: Maybe<OrderBoardMoveResult>;
  message: Scalars['String']['output'];
  success: Scalars['Boolean']['output'];
};

export type OrderBoardMoveResult = {
  __typename?: 'OrderBoardMoveResult';
  changed: Scalars['Boolean']['output'];
  changedAt: Scalars['String']['output'];
  fromStatusId: Scalars['ID']['output'];
  pCodeRef: Scalars['String']['output'];
  toStatusId: Scalars['ID']['output'];
  toStatusName: Scalars['String']['output'];
};

export enum OrderBoardSortMode {
  Date = 'DATE',
  Manual = 'MANUAL'
}

export type OrderNote = {
  __typename?: 'OrderNote';
  /** Who wrote it (name kept as it was when the note was written). */
  authorId: Scalars['ID']['output'];
  authorName: Scalars['String']['output'];
  body: Scalars['String']['output'];
  createdAt: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  pCodeRef: Scalars['String']['output'];
};

export type OrderNotesPayload = {
  __typename?: 'OrderNotesPayload';
  code?: Maybe<Scalars['String']['output']>;
  message?: Maybe<Scalars['String']['output']>;
  notes: Array<OrderNote>;
  success: Scalars['Boolean']['output'];
};

export type OrderPapu = {
  __typename?: 'OrderPapu';
  id?: Maybe<Scalars['String']['output']>;
  idStore?: Maybe<Scalars['String']['output']>;
  pdpId?: Maybe<Scalars['String']['output']>;
  totalProductsPrice?: Maybe<Scalars['Int']['output']>;
  unidProducts?: Maybe<Scalars['Int']['output']>;
};

export enum OrderStatusCategory {
  /** CONCLUIDA / RECHAZADA (and the derived DEVUELTAS): money and accounting; governed by sales and cancellations. */
  Financial = 'FINANCIAL',
  /** Operational only; the store defines how orders move between them. */
  Internal = 'INTERNAL'
}

/** Input to update the priority of multiple status types */
export type OrderStatusPriorityInput = {
  idStatus: Scalars['ID']['input'];
  priority: Scalars['Int']['input'];
};

export type OrderStatusResponse = {
  __typename?: 'OrderStatusResponse';
  data?: Maybe<Array<Maybe<OrderStatusType>>>;
  errors?: Maybe<Array<Maybe<Errors>>>;
  message?: Maybe<Scalars['String']['output']>;
  success?: Maybe<Scalars['Boolean']['output']>;
};

/** Represents the status type of an order */
export type OrderStatusType = {
  __typename?: 'OrderStatusType';
  backgroundColor?: Maybe<Scalars['String']['output']>;
  color?: Maybe<Scalars['String']['output']>;
  createdAt?: Maybe<Scalars['DateTime']['output']>;
  description?: Maybe<Scalars['String']['output']>;
  idStatus?: Maybe<Scalars['ID']['output']>;
  name?: Maybe<Scalars['String']['output']>;
  priority?: Maybe<Scalars['Int']['output']>;
  state?: Maybe<Scalars['Int']['output']>;
  updatedAt?: Maybe<Scalars['DateTime']['output']>;
};

/** Input used to create or update an order status type */
export type OrderStatusTypeInput = {
  backgroundColor?: InputMaybe<Scalars['String']['input']>;
  color?: InputMaybe<Scalars['String']['input']>;
  description?: InputMaybe<Scalars['String']['input']>;
  name: Scalars['String']['input'];
  /** Ignored: the server places new statuses at the end of the internal ones. */
  priority?: InputMaybe<Scalars['Int']['input']>;
  /** Ignored: statuses created by the store are always internal. */
  state?: InputMaybe<Scalars['Int']['input']>;
};

export type OrderTotals = {
  __typename?: 'OrderTotals';
  exactValue?: Maybe<Scalars['String']['output']>;
  key?: Maybe<Scalars['String']['output']>;
  name?: Maybe<Scalars['String']['output']>;
  numericValue?: Maybe<Scalars['Float']['output']>;
  unit?: Maybe<SaleTotalUnit>;
  value?: Maybe<Scalars['String']['output']>;
};

/** The store's flow between internal statuses (Jira-style). When disabled, internal statuses move freely. */
export type OrderWorkflow = {
  __typename?: 'OrderWorkflow';
  enabled: Scalars['Boolean']['output'];
  statuses: Array<OrderWorkflowStatus>;
  transitions: Array<OrderWorkflowTransition>;
  version: Scalars['Int']['output'];
};

export type OrderWorkflowStatus = {
  __typename?: 'OrderWorkflowStatus';
  backgroundColor?: Maybe<Scalars['String']['output']>;
  category: OrderStatusCategory;
  color?: Maybe<Scalars['String']['output']>;
  /** Created by the store (can be edited and removed); system statuses cannot. */
  custom: Scalars['Boolean']['output'];
  description?: Maybe<Scalars['String']['output']>;
  idStatus: Scalars['ID']['output'];
  /** Final for the store: an order cannot leave it by drag. */
  locked: Scalars['Boolean']['output'];
  name: Scalars['String']['output'];
  priority?: Maybe<Scalars['Int']['output']>;
  state: Scalars['Int']['output'];
};

export type OrderWorkflowTransition = {
  __typename?: 'OrderWorkflowTransition';
  fromStatusId: Scalars['ID']['output'];
  toStatusId: Scalars['ID']['output'];
};

export type OrderWorkflowTransitionInput = {
  fromStatusId: Scalars['ID']['input'];
  toStatusId: Scalars['ID']['input'];
};

export type Pagination = {
  __typename?: 'Pagination';
  currentPage?: Maybe<Scalars['Int']['output']>;
  totalPages?: Maybe<Scalars['Int']['output']>;
  totalRecords?: Maybe<Scalars['Int']['output']>;
};

/** Device admitted in the store's local network with a pairing code. */
export type PairedDevice = {
  __typename?: 'PairedDevice';
  /** Accounts with a live session on this device right now (empty when revoked). */
  activeUsers: Array<PairedDeviceUser>;
  createdAt: Scalars['DateTime']['output'];
  /** The device making this request. */
  current: Scalars['Boolean']['output'];
  id: Scalars['ID']['output'];
  lastIp?: Maybe<Scalars['String']['output']>;
  lastSeenAt?: Maybe<Scalars['DateTime']['output']>;
  name: Scalars['String']['output'];
  revokedAt?: Maybe<Scalars['DateTime']['output']>;
  /** Readable browser and system, from the User-Agent at pairing. */
  userAgent?: Maybe<Scalars['String']['output']>;
};

/** Account signed in on a paired device. */
export type PairedDeviceUser = {
  __typename?: 'PairedDeviceUser';
  email?: Maybe<Scalars['String']['output']>;
  lastActiveAt?: Maybe<Scalars['DateTime']['output']>;
  name?: Maybe<Scalars['String']['output']>;
  /** Temporary employee access (QR) instead of an account session. */
  temporary: Scalars['Boolean']['output'];
  userId: Scalars['ID']['output'];
};

export type PasswordSetupLinkResponse = {
  __typename?: 'PasswordSetupLinkResponse';
  message: Scalars['String']['output'];
  success: Scalars['Boolean']['output'];
};

export type PaymentApplicationInput = {
  amount: Scalars['String']['input'];
  invoiceId: Scalars['ID']['input'];
};

/** Domain Entity: PaymentMethod */
export type PaymentMethod = {
  __typename?: 'PaymentMethod';
  createdAt?: Maybe<Scalars['String']['output']>;
  icon: Scalars['String']['output'];
  name: Scalars['String']['output'];
  payId: Scalars['ID']['output'];
  paymentPriority: Scalars['Int']['output'];
  state: Scalars['String']['output'];
  updatedAt?: Maybe<Scalars['String']['output']>;
};

export type PendingReceiptLine = {
  __typename?: 'PendingReceiptLine';
  pending: Scalars['Int']['output'];
  receiptId: Scalars['ID']['output'];
  receiptLineId: Scalars['ID']['output'];
  receiptNumber: Scalars['Int']['output'];
  unitCost: Scalars['String']['output'];
  unitId: Scalars['ID']['output'];
  unitName?: Maybe<Scalars['String']['output']>;
  unitType: Scalars['String']['output'];
};

export type PendingReceiptLinesPayload = {
  __typename?: 'PendingReceiptLinesPayload';
  code?: Maybe<Scalars['String']['output']>;
  items: Array<PendingReceiptLine>;
  message?: Maybe<Scalars['String']['output']>;
  success: Scalars['Boolean']['output'];
};

/** Venta del POS guardada en espera para retomarla después (no es una venta). */
export type PendingSale = {
  __typename?: 'PendingSale';
  claimedBy?: Maybe<Scalars['String']['output']>;
  completedAt?: Maybe<Scalars['DateTime']['output']>;
  createdAt: Scalars['DateTime']['output'];
  createdBy: Scalars['String']['output'];
  customerDocument?: Maybe<Scalars['String']['output']>;
  customerName?: Maybe<Scalars['String']['output']>;
  customerPhone?: Maybe<Scalars['String']['output']>;
  id: Scalars['ID']['output'];
  itemCount: Scalars['Int']['output'];
  /** true si la orden está en curso por otro usuario. */
  lockedByOther: Scalars['Boolean']['output'];
  reference?: Maybe<Scalars['String']['output']>;
  saleReference?: Maybe<Scalars['String']['output']>;
  /** Carrito serializado (JSON) que restaura el POS. */
  snapshot: Scalars['String']['output'];
  /** PENDING | IN_PROGRESS | COMPLETED | CANCELLED */
  status: Scalars['String']['output'];
  ticket: Scalars['String']['output'];
  total: Scalars['String']['output'];
  updatedAt: Scalars['DateTime']['output'];
  version: Scalars['Int']['output'];
};

export type PendingSaleInput = {
  customerDocument?: InputMaybe<Scalars['String']['input']>;
  customerName?: InputMaybe<Scalars['String']['input']>;
  customerPhone?: InputMaybe<Scalars['String']['input']>;
  /** Versión que el cliente editó: si la orden cambió en otro dispositivo, se rechaza (CONFLICT). */
  expectedVersion?: InputMaybe<Scalars['Int']['input']>;
  id: Scalars['ID']['input'];
  itemCount: Scalars['Int']['input'];
  itemsSummary?: InputMaybe<Scalars['String']['input']>;
  reference?: InputMaybe<Scalars['String']['input']>;
  snapshot: Scalars['String']['input'];
  ticket: Scalars['String']['input'];
  total: Scalars['String']['input'];
};

/** Devolución externa pendiente de confirmar (R-01). El dinero, el inventario y el libro no cambian hasta confirmarla. */
export type PendingSaleRefund = {
  __typename?: 'PendingSaleRefund';
  /** Días completos desde la solicitud. */
  ageDays: Scalars['Int']['output'];
  amountMinor: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  reason: Scalars['String']['output'];
  requestedAt: Scalars['String']['output'];
  requestedBy: Scalars['ID']['output'];
  saleId: Scalars['ID']['output'];
  saleReference: Scalars['String']['output'];
};

export type PendingSaleResult = {
  __typename?: 'PendingSaleResult';
  code?: Maybe<Scalars['String']['output']>;
  message: Scalars['String']['output'];
  pendingSale?: Maybe<PendingSale>;
  success: Scalars['Boolean']['output'];
};

export type PermissionCatalog = {
  __typename?: 'PermissionCatalog';
  actionLabels: Scalars['JSON']['output'];
  actions: Array<Scalars['String']['output']>;
  /** Políticas por operación GraphQL, para que la UI no pida lo que el rol no puede. */
  operations: Array<OperationPolicyView>;
  views: Array<PermissionViewDefinition>;
};

export type PermissionViewDefinition = {
  __typename?: 'PermissionViewDefinition';
  actions: Array<Scalars['String']['output']>;
  label: Scalars['String']['output'];
  view: Scalars['String']['output'];
};

export type PreviousCashFloat = {
  __typename?: 'PreviousCashFloat';
  closedAt: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  retainedMinor: Scalars['String']['output'];
};

export type PrintReceiptSampleResponse = {
  __typename?: 'PrintReceiptSampleResponse';
  message: Scalars['String']['output'];
  success: Scalars['Boolean']['output'];
};

export type PrintSaleTicketResponse = {
  __typename?: 'PrintSaleTicketResponse';
  data?: Maybe<Scalars['String']['output']>;
  message?: Maybe<Scalars['String']['output']>;
  success: Scalars['Boolean']['output'];
};

export type PrinterDevice = {
  __typename?: 'PrinterDevice';
  alias?: Maybe<Scalars['String']['output']>;
  /** Claves del perfil cambiadas en este equipo (se pueden restablecer). */
  configuredKeys: Array<Scalars['String']['output']>;
  description: Scalars['String']['output'];
  /** Compatible con tickets ESC/POS. */
  eligible: Scalars['Boolean']['output'];
  /** Oculta por el usuario en la lista. */
  hidden: Scalars['Boolean']['output'];
  isConfiguredDefault: Scalars['Boolean']['output'];
  isSystemDefault: Scalars['Boolean']['output'];
  /** Aparece en la lista de impresión (la virtual solo si es la predeterminada). */
  listed: Scalars['Boolean']['output'];
  model?: Maybe<Scalars['String']['output']>;
  name: Scalars['String']['output'];
  /** Trabajos pendientes informados por la cola del sistema, si está disponible. */
  pendingJobs?: Maybe<Scalars['Int']['output']>;
  profile: PrinterDeviceProfile;
  /** escpos | star-prnt | star-line | zpl | tspl | cpcl | office | unknown */
  protocol: Scalars['String']['output'];
  provenance: Array<PrinterProfileProvenance>;
  /** paper-out | paper-low | cover-open | jam | cutter-error | offline | paused | other */
  reasons: Array<Scalars['String']['output']>;
  /** Se puede eliminar del sistema operativo (no aplica a copias detectadas por red ni a TCP/virtual). */
  removable: Scalars['Boolean']['output'];
  roles: Array<Scalars['String']['output']>;
  /** ready | busy | stopped | offline | unknown (según el sistema operativo) */
  state: Scalars['String']['output'];
  /** Copia de red de una impresora compartida detectada por el sistema (no es una cola instalada). */
  transient: Scalars['Boolean']['output'];
  /** cups | windows | tcp | virtual */
  transport: Scalars['String']['output'];
};

/** Perfil físico de una impresora térmica (configuración de este equipo). */
export type PrinterDeviceProfile = {
  __typename?: 'PrinterDeviceProfile';
  /** if-missing | never */
  autoCut: Scalars['String']['output'];
  codePage: Scalars['String']['output'];
  codePageId: Scalars['Int']['output'];
  /** full | partial | none */
  cut: Scalars['String']['output'];
  cutFeed: Scalars['Int']['output'];
  /** threshold | floyd-steinberg */
  dither: Scalars['String']['output'];
  drawer: Scalars['Boolean']['output'];
  kanjiOff: Scalars['Boolean']['output'];
  /** native | raster */
  qr: Scalars['String']['output'];
  /** gs-v0 | esc-star */
  raster: Scalars['String']['output'];
  threshold: Scalars['Int']['output'];
  /** Ancho imprimible en puntos: 384 = 58 mm, 512 = 80 mm a 180 dpi, 576 = 80 mm a 203 dpi. */
  widthDots: Scalars['Int']['output'];
};

export type PrinterOverview = {
  __typename?: 'PrinterOverview';
  /** false si el servidor de impresión no corre en este back (p. ej. despliegue en la nube). */
  available: Scalars['Boolean']['output'];
  defaultPrinter?: Maybe<Scalars['String']['output']>;
  devices: Array<PrinterDevice>;
  driverErrors: Array<Scalars['String']['output']>;
  /** Impresora que se usa cuando no se indica ninguna. */
  effectivePrinter?: Maybe<Scalars['String']['output']>;
  message?: Maybe<Scalars['String']['output']>;
  port?: Maybe<Scalars['Int']['output']>;
  roles: Array<PrinterRoleAssignment>;
};

export type PrinterProfileInput = {
  autoCut?: InputMaybe<Scalars['String']['input']>;
  codePage?: InputMaybe<Scalars['String']['input']>;
  cut?: InputMaybe<Scalars['String']['input']>;
  cutFeed?: InputMaybe<Scalars['Int']['input']>;
  dither?: InputMaybe<Scalars['String']['input']>;
  drawer?: InputMaybe<Scalars['Boolean']['input']>;
  kanjiOff?: InputMaybe<Scalars['Boolean']['input']>;
  qr?: InputMaybe<Scalars['String']['input']>;
  raster?: InputMaybe<Scalars['String']['input']>;
  threshold?: InputMaybe<Scalars['Int']['input']>;
  widthDots?: InputMaybe<Scalars['Int']['input']>;
};

/** Origen de un valor del perfil: configured | env | documented | estimated | default. */
export type PrinterProfileProvenance = {
  __typename?: 'PrinterProfileProvenance';
  key: Scalars['String']['output'];
  source: Scalars['String']['output'];
};

export type PrinterRoleAssignment = {
  __typename?: 'PrinterRoleAssignment';
  printer: Scalars['String']['output'];
  /** receipt | kitchen | bar | dispatch | cash-close | refund */
  role: Scalars['String']['output'];
};

export type PrinterSettingsInput = {
  /** Vacío para quitar el alias. */
  alias?: InputMaybe<Scalars['String']['input']>;
  name: Scalars['String']['input'];
  profile?: InputMaybe<PrinterProfileInput>;
  /** Claves que vuelven al valor detectado. */
  resetKeys?: InputMaybe<Array<Scalars['String']['input']>>;
};

export type PrinterTestResult = {
  __typename?: 'PrinterTestResult';
  code?: Maybe<Scalars['String']['output']>;
  jobId?: Maybe<Scalars['String']['output']>;
  message: Scalars['String']['output'];
  success: Scalars['Boolean']['output'];
  /** true: la impresora pudo recibir el trabajo; revisar el papel antes de repetir. */
  uncertain: Scalars['Boolean']['output'];
};

/** What disabling a product touches: the product and its active extras that control stock. Options and sub-options carry no stock. */
export type ProductDisableImpact = {
  __typename?: 'ProductDisableImpact';
  name: Scalars['String']['output'];
  pId: Scalars['ID']['output'];
  /** 1 active, 0 disabled, -1 archived. */
  state: Scalars['Int']['output'];
  totalReserved: Scalars['Int']['output'];
  totalUnits: Scalars['Int']['output'];
  units: Array<ProductDisableImpactUnit>;
};

export type ProductDisableImpactUnit = {
  __typename?: 'ProductDisableImpactUnit';
  name: Scalars['String']['output'];
  /** Units committed in open tabs / waitlist orders. */
  reserved: Scalars['Int']['output'];
  stock: Scalars['Int']['output'];
  unitId: Scalars['ID']['output'];
  unitType: Scalars['String']['output'];
};

export type ProductFood = {
  __typename?: 'ProductFood';
  ExtProductFoodOptional?: Maybe<Array<Maybe<ExtProductFoodOptional>>>;
  ExtProductFoodsAll?: Maybe<Array<Maybe<ExtProductFood>>>;
  ProAssurance?: Maybe<Scalars['String']['output']>;
  ProBarCode?: Maybe<Scalars['String']['output']>;
  ProDelivery?: Maybe<Scalars['Int']['output']>;
  ProDescription?: Maybe<Scalars['String']['output']>;
  ProDescuento?: Maybe<Scalars['Float']['output']>;
  ProHeight?: Maybe<Scalars['Float']['output']>;
  ProImage?: Maybe<Scalars['String']['output']>;
  ProLength?: Maybe<Scalars['String']['output']>;
  ProOutstanding?: Maybe<Scalars['Int']['output']>;
  ProPrice?: Maybe<Scalars['Float']['output']>;
  ProProtegido?: Maybe<Scalars['Int']['output']>;
  ProQuantity?: Maybe<Scalars['Int']['output']>;
  ProStar?: Maybe<Scalars['Int']['output']>;
  ProUniDisponibles?: Maybe<Scalars['String']['output']>;
  ProVoltaje?: Maybe<Scalars['String']['output']>;
  ProWeight?: Maybe<Scalars['String']['output']>;
  ProWidth?: Maybe<Scalars['Int']['output']>;
  ValueDelivery?: Maybe<Scalars['Float']['output']>;
  area?: Maybe<Array<Maybe<Area>>>;
  /** max(0, stock − reservedStock): what any channel can still sell or reserve. */
  availableStock?: Maybe<Scalars['Int']['output']>;
  cId?: Maybe<Scalars['ID']['output']>;
  caId?: Maybe<Scalars['ID']['output']>;
  carProId?: Maybe<Scalars['ID']['output']>;
  /** Id del producto original del catálogo cuando esta fila es la copia vendida (pId es el de la copia). */
  catalogProductId?: Maybe<Scalars['ID']['output']>;
  /** Estado actual del producto original: 1 activo, 0 desactivado, -1 archivado; null si ya no existe. */
  catalogState?: Maybe<Scalars['Int']['output']>;
  colorId?: Maybe<Scalars['ID']['output']>;
  createdAt?: Maybe<Scalars['DateTime']['output']>;
  ctId?: Maybe<Scalars['ID']['output']>;
  dId?: Maybe<Scalars['ID']['output']>;
  extrasCount?: Maybe<Scalars['Int']['output']>;
  fId?: Maybe<Scalars['ID']['output']>;
  feat?: Maybe<Array<Maybe<Feature>>>;
  free?: Maybe<Scalars['Int']['output']>;
  getAllAvailableProduct?: Maybe<Array<Maybe<AvailableProduct>>>;
  getOneTags?: Maybe<TagsProduct>;
  getStore?: Maybe<Store>;
  idStore?: Maybe<Scalars['ID']['output']>;
  itemType?: Maybe<Scalars['String']['output']>;
  manageStock?: Maybe<Scalars['Boolean']['output']>;
  maxStock?: Maybe<Scalars['Int']['output']>;
  minStock?: Maybe<Scalars['Int']['output']>;
  pCode?: Maybe<Scalars['String']['output']>;
  pId?: Maybe<Scalars['ID']['output']>;
  pName?: Maybe<Scalars['String']['output']>;
  pState?: Maybe<Scalars['Int']['output']>;
  priceIncludesTax?: Maybe<Scalars['Boolean']['output']>;
  product_availables?: Maybe<Array<Maybe<AvailableProduct>>>;
  /** Units committed to active orders (open table tabs). */
  reservedStock?: Maybe<Scalars['Int']['output']>;
  sTateLogistic?: Maybe<Scalars['Int']['output']>;
  /** max(0, reservedStock − stock): committed beyond what physically exists. */
  shortageStock?: Maybe<Scalars['Int']['output']>;
  sizeId?: Maybe<Scalars['ID']['output']>;
  stock?: Maybe<Scalars['Int']['output']>;
  stockStatus?: Maybe<ProductStockStatus>;
  supplyType?: Maybe<Scalars['String']['output']>;
  taxCode?: Maybe<Scalars['String']['output']>;
  taxPreview?: Maybe<ProductTaxPreview>;
  tgId?: Maybe<Scalars['ID']['output']>;
  totalSold?: Maybe<Scalars['Int']['output']>;
  tpId?: Maybe<Scalars['ID']['output']>;
  updatedAt?: Maybe<Scalars['DateTime']['output']>;
  vat?: Maybe<Scalars['Float']['output']>;
};

export type ProductFoodsResultAll = {
  __typename?: 'ProductFoodsResultAll';
  data?: Maybe<Array<Maybe<ProductFood>>>;
  message: Scalars['String']['output'];
  pagination: Pagination;
  success: Scalars['Boolean']['output'];
};

export enum ProductImportAction {
  Create = 'CREATE',
  Skip = 'SKIP',
  /** Producto existente: aplica solo los campos de updateFields y/o la operación de existencias. */
  Update = 'UPDATE'
}

/** Decisión masiva: aplica el patch a todas las filas del filtro. */
export type ProductImportBulkPatch = {
  action?: InputMaybe<ProductImportAction>;
  adjustReason?: InputMaybe<Scalars['String']['input']>;
  category?: InputMaybe<Scalars['String']['input']>;
  categoryId?: InputMaybe<Scalars['ID']['input']>;
  /** Misma semántica que en el patch por fila. */
  clearFields?: InputMaybe<Array<Scalars['String']['input']>>;
  costIncludesTax?: InputMaybe<Scalars['String']['input']>;
  createCategory?: InputMaybe<Scalars['Boolean']['input']>;
  /** En filas que no son PURCHASE se ignora. */
  documentKey?: InputMaybe<Scalars['String']['input']>;
  filter: ProductImportRowFilter;
  linkSupplier?: InputMaybe<Scalars['Boolean']['input']>;
  purchaseDestination?: InputMaybe<Scalars['String']['input']>;
  /** En filas que no son PURCHASE no tiene efecto económico. */
  purchaseTaxCode?: InputMaybe<Scalars['String']['input']>;
  quantityMode?: InputMaybe<ProductImportQuantityMode>;
  stockMode?: InputMaybe<ProductImportStockMode>;
  supplier?: InputMaybe<Scalars['String']['input']>;
  supplierId?: InputMaybe<Scalars['ID']['input']>;
  taxCode?: InputMaybe<Scalars['String']['input']>;
  updateFields?: InputMaybe<Array<ProductImportField>>;
  /** Coincidencias dudosas con un solo candidato: usa ese producto del catálogo. */
  useSuggestedMatch?: InputMaybe<Scalars['Boolean']['input']>;
};

export type ProductImportDocument = {
  __typename?: 'ProductImportDocument';
  docKind: Scalars['String']['output'];
  docNumber: Scalars['String']['output'];
  docPrefix?: Maybe<Scalars['String']['output']>;
  dueDate?: Maybe<Scalars['String']['output']>;
  issueDate: Scalars['String']['output'];
  key: Scalars['String']['output'];
  supplierId: Scalars['ID']['output'];
  supplierName?: Maybe<Scalars['String']['output']>;
};

export type ProductImportDocumentInput = {
  docKind: Scalars['String']['input'];
  docNumber: Scalars['String']['input'];
  docPrefix?: InputMaybe<Scalars['String']['input']>;
  dueDate?: InputMaybe<Scalars['String']['input']>;
  issueDate: Scalars['String']['input'];
  key: Scalars['String']['input'];
  supplierId: Scalars['ID']['input'];
};

/** Preguntas pendientes sobre productos que ya están en el catálogo. */
export enum ProductImportExistingDecision {
  Any = 'ANY',
  /** ¿Se cambia el precio o se conserva? */
  Price = 'PRICE',
  /** ¿La cantidad se suma o es el total? */
  Stock = 'STOCK'
}

export enum ProductImportField {
  Barcode = 'BARCODE',
  Category = 'CATEGORY',
  Name = 'NAME',
  SalePrice = 'SALE_PRICE',
  Tax = 'TAX'
}

export type ProductImportFile = {
  __typename?: 'ProductImportFile';
  code?: Maybe<Scalars['String']['output']>;
  contentBase64?: Maybe<Scalars['String']['output']>;
  fileName?: Maybe<Scalars['String']['output']>;
  message?: Maybe<Scalars['String']['output']>;
  mimeType?: Maybe<Scalars['String']['output']>;
  success: Scalars['Boolean']['output'];
};

export type ProductImportIssue = {
  __typename?: 'ProductImportIssue';
  code: Scalars['String']['output'];
  /** Campo de la fila al que aplica (name, barcode, salePrice…), si corresponde. */
  field?: Maybe<Scalars['String']['output']>;
  level: ProductImportIssueLevel;
  message: Scalars['String']['output'];
};

export enum ProductImportIssueLevel {
  Error = 'ERROR',
  Warning = 'WARNING'
}

export type ProductImportJob = {
  __typename?: 'ProductImportJob';
  confirmedAt?: Maybe<Scalars['String']['output']>;
  createdAt: Scalars['String']['output'];
  createdBy?: Maybe<Scalars['String']['output']>;
  createdByName?: Maybe<Scalars['String']['output']>;
  documents: Array<ProductImportDocument>;
  error?: Maybe<Scalars['String']['output']>;
  failedRows: Scalars['Int']['output'];
  fileName: Scalars['String']['output'];
  finishedAt?: Maybe<Scalars['String']['output']>;
  id: Scalars['ID']['output'];
  processedRows: Scalars['Int']['output'];
  report?: Maybe<ProductImportReport>;
  status: ProductImportStatus;
  summary?: Maybe<ProductImportSummary>;
  totalRows: Scalars['Int']['output'];
};

export type ProductImportJobPage = {
  __typename?: 'ProductImportJobPage';
  code?: Maybe<Scalars['String']['output']>;
  items: Array<ProductImportJob>;
  message?: Maybe<Scalars['String']['output']>;
  success: Scalars['Boolean']['output'];
  total: Scalars['Int']['output'];
};

export type ProductImportJobPayload = {
  __typename?: 'ProductImportJobPayload';
  code?: Maybe<Scalars['String']['output']>;
  job?: Maybe<ProductImportJob>;
  message?: Maybe<Scalars['String']['output']>;
  success: Scalars['Boolean']['output'];
};

export type ProductImportMatch = {
  __typename?: 'ProductImportMatch';
  barcode?: Maybe<Scalars['String']['output']>;
  /** true cuando el código identifica el producto sin ambigüedad. */
  exact: Scalars['Boolean']['output'];
  name: Scalars['String']['output'];
  productId: Scalars['ID']['output'];
  /** BARCODE | SKU | SUPPLIER_SKU | NAME */
  reason: Scalars['String']['output'];
  salePrice?: Maybe<Scalars['String']['output']>;
  sku?: Maybe<Scalars['String']['output']>;
  stock: Scalars['Int']['output'];
};

export type ProductImportNameCount = {
  __typename?: 'ProductImportNameCount';
  name: Scalars['String']['output'];
  rows: Scalars['Int']['output'];
};

export type ProductImportProfit = {
  __typename?: 'ProductImportProfit';
  /** Utilidad bruta por unidad. */
  grossProfitUnit?: Maybe<Scalars['String']['output']>;
  /** investment, potentialSale y potentialProfit son por la cantidad de la fila (en SET, por la diferencia que entra; 0 si se decidió no ingresar existencias). */
  investment?: Maybe<Scalars['String']['output']>;
  /** Utilidad bruta / base de venta, en porcentaje con 2 decimales. No es markup. */
  marginPercent?: Maybe<Scalars['String']['output']>;
  potentialProfit?: Maybe<Scalars['String']['output']>;
  potentialSale?: Maybe<Scalars['String']['output']>;
  priceIncludesTax?: Maybe<Scalars['Boolean']['output']>;
  /** Base de venta sin impuesto por unidad. */
  saleBase?: Maybe<Scalars['String']['output']>;
  salePrice?: Maybe<Scalars['String']['output']>;
  status: ProductImportProfitStatus;
  /** Impuesto por unidad. */
  taxAmount?: Maybe<Scalars['String']['output']>;
  taxCode?: Maybe<Scalars['String']['output']>;
  taxLabel?: Maybe<Scalars['String']['output']>;
  taxRate?: Maybe<Scalars['String']['output']>;
  /** Costo por unidad. */
  unitCost?: Maybe<Scalars['String']['output']>;
  /** Costo promedio por unidad que quedaría tras la entrada. */
  valuedUnitCost?: Maybe<Scalars['String']['output']>;
};

export enum ProductImportProfitStatus {
  BelowTarget = 'BELOW_TARGET',
  Loss = 'LOSS',
  Ok = 'OK',
  /** Falta costo, precio o tratamiento tributario: no se calcula ni se asume cero. */
  Unknown = 'UNKNOWN',
  Zero = 'ZERO'
}

export type ProductImportProgress = {
  __typename?: 'ProductImportProgress';
  failedRows: Scalars['Int']['output'];
  jobId: Scalars['ID']['output'];
  processedRows: Scalars['Int']['output'];
  status: ProductImportStatus;
  totalRows: Scalars['Int']['output'];
};

export enum ProductImportQuantityMode {
  /** La cantidad se suma a lo que hay. */
  Add = 'ADD',
  /** La cantidad es el total que debe quedar. */
  Set = 'SET'
}

export type ProductImportReport = {
  __typename?: 'ProductImportReport';
  categoriesCreated: Scalars['Int']['output'];
  created: Scalars['Int']['output'];
  durationMs?: Maybe<Scalars['Int']['output']>;
  failed: Scalars['Int']['output'];
  inventoryValue: Scalars['String']['output'];
  journalEntries: Scalars['Int']['output'];
  lossRows: Scalars['Int']['output'];
  potentialProfit?: Maybe<Scalars['String']['output']>;
  potentialSale: Scalars['String']['output'];
  purchasesRegistered: Scalars['Int']['output'];
  skipped: Scalars['Int']['output'];
  stockMovements: Scalars['Int']['output'];
  supplierLinks: Scalars['Int']['output'];
  taxDistribution: Array<ProductImportTaxBucket>;
  unitsIn: Scalars['Int']['output'];
  updated: Scalars['Int']['output'];
  weightedMarginPercent?: Maybe<Scalars['String']['output']>;
};

export type ProductImportRow = {
  __typename?: 'ProductImportRow';
  action: ProductImportAction;
  /** Motivo del ajuste cuando stockMode es ADJUST. */
  adjustReason?: Maybe<Scalars['String']['output']>;
  barcode?: Maybe<Scalars['String']['output']>;
  category?: Maybe<Scalars['String']['output']>;
  categoryId?: Maybe<Scalars['ID']['output']>;
  /** true: el costo unitario incluye el impuesto de compra; false/null: es antes de impuesto. */
  costIncludesTax?: Maybe<Scalars['Boolean']['output']>;
  createCategory: Scalars['Boolean']['output'];
  currentStock?: Maybe<Scalars['Int']['output']>;
  documentKey?: Maybe<Scalars['String']['output']>;
  error?: Maybe<Scalars['String']['output']>;
  id: Scalars['ID']['output'];
  issues: Array<ProductImportIssue>;
  kind: ProductImportRowKind;
  linkSupplier: Scalars['Boolean']['output'];
  matchProductId?: Maybe<Scalars['ID']['output']>;
  matches: Array<ProductImportMatch>;
  name?: Maybe<Scalars['String']['output']>;
  /** Resultado del procesamiento. */
  productId?: Maybe<Scalars['ID']['output']>;
  profit?: Maybe<ProductImportProfit>;
  /** Destinación de la línea de compra: TAXED | EXEMPT | EXCLUDED (misma regla que la factura manual). */
  purchaseDestination?: Maybe<Scalars['String']['output']>;
  /** Impuesto de la línea de compra (código del catálogo). null = no declarado: la compra no se registra. */
  purchaseTaxCode?: Maybe<Scalars['String']['output']>;
  quantity?: Maybe<Scalars['Int']['output']>;
  quantityMode: ProductImportQuantityMode;
  resultingStock?: Maybe<Scalars['Int']['output']>;
  rowNumber: Scalars['Int']['output'];
  salePrice?: Maybe<Scalars['String']['output']>;
  sku?: Maybe<Scalars['String']['output']>;
  state: ProductImportRowState;
  stockMode: ProductImportStockMode;
  supplier?: Maybe<Scalars['String']['output']>;
  supplierId?: Maybe<Scalars['ID']['output']>;
  supplierSku?: Maybe<Scalars['String']['output']>;
  taxCode?: Maybe<Scalars['String']['output']>;
  unitCost?: Maybe<Scalars['String']['output']>;
  updateFields: Array<ProductImportField>;
};

export type ProductImportRowFilter = {
  /** Nombre de categoría del archivo (exacto, sin distinguir mayúsculas ni tildes). */
  category?: InputMaybe<Scalars['String']['input']>;
  existingDecision?: InputMaybe<ProductImportExistingDecision>;
  /** ERROR | WARNING: filas con al menos una incidencia de ese nivel. */
  issueLevel?: InputMaybe<ProductImportIssueLevel>;
  kind?: InputMaybe<ProductImportRowKind>;
  profitStatus?: InputMaybe<ProductImportProfitStatus>;
  /** Texto en nombre, código de barras o referencia. */
  search?: InputMaybe<Scalars['String']['input']>;
  state?: InputMaybe<ProductImportRowState>;
  stockMode?: InputMaybe<ProductImportStockMode>;
  /** Nombre de proveedor del archivo. */
  supplier?: InputMaybe<Scalars['String']['input']>;
  /** true: filas cuya categoría no existe y espera decisión. */
  unresolvedCategory?: InputMaybe<Scalars['Boolean']['input']>;
};

export type ProductImportRowInput = {
  barcode?: InputMaybe<Scalars['String']['input']>;
  category?: InputMaybe<Scalars['String']['input']>;
  /** Celda «Costo incluye IVA»: Sí / No. */
  costIncludesTax?: InputMaybe<Scalars['String']['input']>;
  name?: InputMaybe<Scalars['String']['input']>;
  /** Celda «IVA de compra» tal como viene del archivo (código o etiqueta). */
  purchaseTaxCode?: InputMaybe<Scalars['String']['input']>;
  quantity?: InputMaybe<Scalars['Int']['input']>;
  /** Texto original cuando la celda no es un número entero: la fila queda con error en lugar de perder el dato. */
  quantityText?: InputMaybe<Scalars['String']['input']>;
  rowNumber: Scalars['Int']['input'];
  salePrice?: InputMaybe<Scalars['String']['input']>;
  sku?: InputMaybe<Scalars['String']['input']>;
  supplier?: InputMaybe<Scalars['String']['input']>;
  supplierSku?: InputMaybe<Scalars['String']['input']>;
  /** Preparado | Comprado (opcional). */
  supplyType?: InputMaybe<Scalars['String']['input']>;
  taxCode?: InputMaybe<Scalars['String']['input']>;
  unitCost?: InputMaybe<Scalars['String']['input']>;
};

export enum ProductImportRowKind {
  /** Coincide solo por nombre o con varios productos: requiere decisión. */
  Ambiguous = 'AMBIGUOUS',
  /** Mismo código que otra fila del archivo. */
  DuplicateInFile = 'DUPLICATE_IN_FILE',
  Existing = 'EXISTING',
  New = 'NEW'
}

export type ProductImportRowPage = {
  __typename?: 'ProductImportRowPage';
  code?: Maybe<Scalars['String']['output']>;
  items: Array<ProductImportRow>;
  message?: Maybe<Scalars['String']['output']>;
  success: Scalars['Boolean']['output'];
  total: Scalars['Int']['output'];
};

/** Cambios del usuario sobre una fila; solo se aplican los campos enviados. */
export type ProductImportRowPatch = {
  action?: InputMaybe<ProductImportAction>;
  /** Motivo del ajuste de existencias (máx. 500). Obligatorio para bajar existencias. */
  adjustReason?: InputMaybe<Scalars['String']['input']>;
  barcode?: InputMaybe<Scalars['String']['input']>;
  category?: InputMaybe<Scalars['String']['input']>;
  categoryId?: InputMaybe<Scalars['ID']['input']>;
  /** Campos que deben quedar vacíos: name, barcode, sku, category, salePrice, unitCost, quantity, supplier, supplierSku, taxCode, purchaseTaxCode, costIncludesTax, matchProductId, categoryId, supplierId, documentKey, adjustReason, purchaseDestination. */
  clearFields?: InputMaybe<Array<Scalars['String']['input']>>;
  /** Sí / No */
  costIncludesTax?: InputMaybe<Scalars['String']['input']>;
  createCategory?: InputMaybe<Scalars['Boolean']['input']>;
  documentKey?: InputMaybe<Scalars['String']['input']>;
  id: Scalars['ID']['input'];
  linkSupplier?: InputMaybe<Scalars['Boolean']['input']>;
  matchProductId?: InputMaybe<Scalars['ID']['input']>;
  name?: InputMaybe<Scalars['String']['input']>;
  /** TAXED | EXEMPT | EXCLUDED */
  purchaseDestination?: InputMaybe<Scalars['String']['input']>;
  purchaseTaxCode?: InputMaybe<Scalars['String']['input']>;
  quantity?: InputMaybe<Scalars['Int']['input']>;
  quantityMode?: InputMaybe<ProductImportQuantityMode>;
  salePrice?: InputMaybe<Scalars['String']['input']>;
  sku?: InputMaybe<Scalars['String']['input']>;
  stockMode?: InputMaybe<ProductImportStockMode>;
  supplier?: InputMaybe<Scalars['String']['input']>;
  supplierId?: InputMaybe<Scalars['ID']['input']>;
  supplierSku?: InputMaybe<Scalars['String']['input']>;
  taxCode?: InputMaybe<Scalars['String']['input']>;
  unitCost?: InputMaybe<Scalars['String']['input']>;
  updateFields?: InputMaybe<Array<ProductImportField>>;
};

export enum ProductImportRowState {
  /** Tiene errores que impiden procesarla. */
  Blocked = 'BLOCKED',
  Done = 'DONE',
  Failed = 'FAILED',
  /** Falta una decisión del usuario (p. ej. categoría o proveedor sin resolver, costo o motivo de ajuste). */
  NeedsDecision = 'NEEDS_DECISION',
  Processing = 'PROCESSING',
  /** Lista para procesar. */
  Ready = 'READY',
  Skipped = 'SKIPPED'
}

/**
 * Importación masiva de productos. El trabajo (job) es el borrador: el cliente sube filas por lotes,
 * el servidor las valida y clasifica sin escribir en el catálogo, el usuario decide y solo `confirmProductImport`
 * encola escrituras definitivas. Montos como decimales canónicos en texto ("1250.50"); nunca float.
 */
export enum ProductImportStatus {
  Cancelled = 'CANCELLED',
  Completed = 'COMPLETED',
  CompletedWithErrors = 'COMPLETED_WITH_ERRORS',
  Failed = 'FAILED',
  /** Borrador: recibiendo filas y decisiones. */
  Pending = 'PENDING',
  Processing = 'PROCESSING',
  /** Confirmado, en espera del procesador. */
  Queued = 'QUEUED',
  Validating = 'VALIDATING'
}

export enum ProductImportStockMode {
  /** Bajar existencias a la cantidad indicada con motivo (solo productos existentes). El servidor lo fija cuando quantityMode es SET y la cantidad es menor que el stock. */
  Adjust = 'ADJUST',
  /** Solo catálogo: no entra mercancía. */
  None = 'NONE',
  /** Inventario que ya se tiene: entrada valorada con el costo unitario. Sin proveedor ni deuda. */
  Opening = 'OPENING',
  /** Compra real al proveedor: recepción + factura (cuenta por pagar, impuestos, inventario). */
  Purchase = 'PURCHASE'
}

export type ProductImportSummary = {
  __typename?: 'ProductImportSummary';
  ambiguousRows: Scalars['Int']['output'];
  /** Categorías nuevas que se crearán al confirmar. */
  categoriesToCreate: Scalars['Int']['output'];
  decisionRows: Scalars['Int']['output'];
  duplicateRows: Scalars['Int']['output'];
  errorRows: Scalars['Int']['output'];
  existingRows: Scalars['Int']['output'];
  /** Todos los nombres distintos de categoría del archivo con su número de filas. */
  fileCategories: Array<ProductImportNameCount>;
  /** Todos los nombres distintos de proveedor del archivo con su número de filas. */
  fileSuppliers: Array<ProductImportNameCount>;
  investment: Scalars['String']['output'];
  lossRows: Scalars['Int']['output'];
  newRows: Scalars['Int']['output'];
  potentialProfit?: Maybe<Scalars['String']['output']>;
  potentialSale: Scalars['String']['output'];
  purchases: Scalars['Int']['output'];
  skippedRows: Scalars['Int']['output'];
  /** Filas que vincularán su producto con el proveedor. */
  supplierLinks: Scalars['Int']['output'];
  /** Margen objetivo del comercio en porcentaje; null si no está configurado. */
  targetMarginPercent?: Maybe<Scalars['String']['output']>;
  taxDistribution: Array<ProductImportTaxBucket>;
  toCreate: Scalars['Int']['output'];
  toUpdate: Scalars['Int']['output'];
  totalRows: Scalars['Int']['output'];
  unitsIn: Scalars['Int']['output'];
  unknownProfitRows: Scalars['Int']['output'];
  unresolvedCategories: Array<ProductImportNameCount>;
  unresolvedSuppliers: Array<ProductImportNameCount>;
  warningRows: Scalars['Int']['output'];
  /** Margen bruto ponderado por base de venta; null si no hay filas calculables. */
  weightedMarginPercent?: Maybe<Scalars['String']['output']>;
};

export type ProductImportTaxBucket = {
  __typename?: 'ProductImportTaxBucket';
  label: Scalars['String']['output'];
  rows: Scalars['Int']['output'];
  saleBase: Scalars['String']['output'];
  taxAmount: Scalars['String']['output'];
  taxCode?: Maybe<Scalars['String']['output']>;
};

export enum ProductImportTemplateFormat {
  Csv = 'CSV',
  Xlsx = 'XLSX'
}

/** Filtro de inventario del listado: un estado (regla vendible: físico − reservado en mesas) o MANAGED (con control de stock). */
export enum ProductInventoryFilter {
  Available = 'AVAILABLE',
  LowStock = 'LOW_STOCK',
  Managed = 'MANAGED',
  OutOfStock = 'OUT_OF_STOCK',
  Overstock = 'OVERSTOCK',
  Unmanaged = 'UNMANAGED'
}

/** Indicadores del catálogo sobre todo el resultado filtrado (no la página). stockValue = precio de venta × existencias físicas (valor comercial, no contable). */
export type ProductInventorySummary = {
  __typename?: 'ProductInventorySummary';
  available: Scalars['Int']['output'];
  lowStock: Scalars['Int']['output'];
  managed: Scalars['Int']['output'];
  outOfStock: Scalars['Int']['output'];
  overStock: Scalars['Int']['output'];
  stockValue: Scalars['Float']['output'];
  total: Scalars['Int']['output'];
  unmanaged: Scalars['Int']['output'];
};

export type ProductMovement = {
  __typename?: 'ProductMovement';
  idProduct?: Maybe<Scalars['ID']['output']>;
  productName: Scalars['String']['output'];
  totalMovements: Scalars['Int']['output'];
};

/** Diagnóstico de rentabilidad de un producto (motor único compartido con la tabla de rentabilidad). */
export type ProductProfitability = {
  __typename?: 'ProductProfitability';
  /** true si el producto no es rentable (pérdida, punto de equilibrio o margen bajo el objetivo) o el costo de reposición lo deja así. */
  alert: Scalars['Boolean']['output'];
  history?: Maybe<ProductProfitabilityHistory>;
  period: ProductProfitabilityPeriod;
  priceIncludesTax?: Maybe<Scalars['Boolean']['output']>;
  productId: Scalars['String']['output'];
  productName?: Maybe<Scalars['String']['output']>;
  reasons: Array<ProductProfitabilityReason>;
  recommendations: Array<ProductProfitabilityRecommendation>;
  replacement?: Maybe<ProductProfitabilityReplacement>;
  supplierName?: Maybe<Scalars['String']['output']>;
  targetMarginPct?: Maybe<Scalars['Float']['output']>;
  taxLabel?: Maybe<Scalars['String']['output']>;
  unit: ProductProfitabilityUnit;
  verdict: Scalars['String']['output'];
};

/** Resultado realizado del producto en el periodo: mismos números que la tabla de rentabilidad. */
export type ProductProfitabilityHistory = {
  __typename?: 'ProductProfitabilityHistory';
  cost?: Maybe<Scalars['Float']['output']>;
  marginPct?: Maybe<Scalars['Float']['output']>;
  markupPct?: Maybe<Scalars['Float']['output']>;
  profit?: Maybe<Scalars['Float']['output']>;
  revenueExTax?: Maybe<Scalars['Float']['output']>;
  units: Scalars['Int']['output'];
  verdict: Scalars['String']['output'];
};

export type ProductProfitabilityPeriod = {
  __typename?: 'ProductProfitabilityPeriod';
  endAt: Scalars['String']['output'];
  startAt: Scalars['String']['output'];
};

export type ProductProfitabilityReason = {
  __typename?: 'ProductProfitabilityReason';
  amount?: Maybe<Scalars['Float']['output']>;
  code: Scalars['String']['output'];
  percent?: Maybe<Scalars['Float']['output']>;
  /** CRITICAL | WARNING | INFO */
  severity: Scalars['String']['output'];
  units?: Maybe<Scalars['Int']['output']>;
};

export type ProductProfitabilityRecommendation = {
  __typename?: 'ProductProfitabilityRecommendation';
  code: Scalars['String']['output'];
  /** Costo unitario máximo sugerido. */
  cost?: Maybe<Scalars['Float']['output']>;
  /** Precio de venta sugerido (con impuesto si el producto lo incluye). */
  price?: Maybe<Scalars['Float']['output']>;
};

/** Margen con el último costo del proveedor cuando es mayor que el costo vigente. */
export type ProductProfitabilityReplacement = {
  __typename?: 'ProductProfitabilityReplacement';
  cost: Scalars['Float']['output'];
  marginPct?: Maybe<Scalars['Float']['output']>;
  profit?: Maybe<Scalars['Float']['output']>;
  verdict: Scalars['String']['output'];
};

/** Un mes de la tendencia de rentabilidad de un producto; null = el motor no pudo calcularlo (sin ventas o datos incompletos). */
export type ProductProfitabilityTrendPoint = {
  __typename?: 'ProductProfitabilityTrendPoint';
  cost?: Maybe<Scalars['Float']['output']>;
  endAt: Scalars['String']['output'];
  marginPct?: Maybe<Scalars['Float']['output']>;
  /** AAAA-MM en la zona del comercio. */
  month: Scalars['String']['output'];
  profit?: Maybe<Scalars['Float']['output']>;
  revenueExTax?: Maybe<Scalars['Float']['output']>;
  startAt: Scalars['String']['output'];
  /** El mes tuvo ventas con impuesto: el ingreso sin impuestos por producto no se puede separar (queda null). */
  taxedPeriod: Scalars['Boolean']['output'];
  units: Scalars['Int']['output'];
  verdict: Scalars['String']['output'];
};

/** Precio vigente contra costo unitario vigente. Montos en unidades de moneda. */
export type ProductProfitabilityUnit = {
  __typename?: 'ProductProfitabilityUnit';
  /** Base sin impuesto calculada con el mismo motor del cobro. */
  base?: Maybe<Scalars['Float']['output']>;
  cost?: Maybe<Scalars['Float']['output']>;
  /** AVERAGE (promedio ponderado) | SALES_HISTORY (costo congelado de lo vendido) | SUPPLIER_LAST (último costo del proveedor) | NONE */
  costSource: Scalars['String']['output'];
  marginPct?: Maybe<Scalars['Float']['output']>;
  markupPct?: Maybe<Scalars['Float']['output']>;
  /** Precio de venta (con impuesto si el producto lo incluye). */
  price?: Maybe<Scalars['Float']['output']>;
  profit?: Maybe<Scalars['Float']['output']>;
  tax?: Maybe<Scalars['Float']['output']>;
  verdict: Scalars['String']['output'];
};

/** Ventas de un producto del catálogo, mes a mes, de un año calendario del negocio. */
export type ProductSalesByMonth = {
  __typename?: 'ProductSalesByMonth';
  isPartial: Scalars['Boolean']['output'];
  months: Array<ProductSalesMonth>;
  productId: Scalars['ID']['output'];
  timezone: Scalars['String']['output'];
  year: Scalars['Int']['output'];
};

export type ProductSalesMonth = {
  __typename?: 'ProductSalesMonth';
  discountedRevenue: Scalars['Float']['output'];
  grossRevenue: Scalars['Float']['output'];
  month: Scalars['Int']['output'];
  refundedUnits: Scalars['Int']['output'];
  soldRevenue: Scalars['Float']['output'];
  unitsSold: Scalars['Int']['output'];
};

export type ProductStockMovement = {
  __typename?: 'ProductStockMovement';
  createdAt: Scalars['String']['output'];
  delta: Scalars['Int']['output'];
  id: Scalars['ID']['output'];
  /** ENTRY | SALE | REFUND | ADJUST | OTHER */
  kind: Scalars['String']['output'];
  label: Scalars['String']['output'];
  reason?: Maybe<Scalars['String']['output']>;
};

/** Inventory movement of a product (kardex), described for people. */
export type ProductStockMovementsMonth = {
  __typename?: 'ProductStockMovementsMonth';
  adjustments: Scalars['Int']['output'];
  entries: Scalars['Int']['output'];
  month: Scalars['Int']['output'];
  net: Scalars['Int']['output'];
  refunds: Scalars['Int']['output'];
  sales: Scalars['Int']['output'];
};

export enum ProductStockStatus {
  Available = 'AVAILABLE',
  LowStock = 'LOW_STOCK',
  OutOfStock = 'OUT_OF_STOCK',
  Overstock = 'OVERSTOCK',
  Unmanaged = 'UNMANAGED'
}

export type ProductTaxChange = {
  __typename?: 'ProductTaxChange';
  actorId?: Maybe<Scalars['String']['output']>;
  createdAt: Scalars['String']['output'];
  /** taxCode | priceIncludesTax */
  field: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  nextValue?: Maybe<Scalars['String']['output']>;
  pId: Scalars['ID']['output'];
  /** null = heredaba de la tienda */
  previousValue?: Maybe<Scalars['String']['output']>;
  /** CREATE | EDIT | BULK */
  source: Scalars['String']['output'];
};

export type ProductTaxChangePage = {
  __typename?: 'ProductTaxChangePage';
  items: Array<ProductTaxChange>;
  max: Scalars['Int']['output'];
  page: Scalars['Int']['output'];
  total: Scalars['Int']['output'];
};

export type ProductTaxPreview = {
  __typename?: 'ProductTaxPreview';
  amountPerUnit?: Maybe<Scalars['Money']['output']>;
  base: Scalars['Money']['output'];
  code: Scalars['String']['output'];
  included: Scalars['Boolean']['output'];
  label: Scalars['String']['output'];
  rate: Scalars['Float']['output'];
  source?: Maybe<Scalars['String']['output']>;
  tax: Scalars['Money']['output'];
  warning?: Maybe<Scalars['String']['output']>;
};

/** R3.04: estado de resultados desde el libro diario. Montos decimales exactos; margen en % (null sin costo). */
export type ProfitAndLoss = {
  __typename?: 'ProfitAndLoss';
  costOfSales: Scalars['String']['output'];
  costRecorded: Scalars['Boolean']['output'];
  expenses: Scalars['String']['output'];
  from: Scalars['String']['output'];
  grossMargin?: Maybe<Scalars['String']['output']>;
  grossProfit: Scalars['String']['output'];
  /** true mientras el resultado no sea una utilidad definitiva (p. ej. sin costo de ventas registrado). */
  incomplete: Scalars['Boolean']['output'];
  /** Motivos de incomplete (vacío si está completo). */
  incompleteReasons: Array<Scalars['String']['output']>;
  netProfit: Scalars['String']['output'];
  netRevenue: Scalars['String']['output'];
  operatingProfit: Scalars['String']['output'];
  operatingRevenue: Scalars['String']['output'];
  otherIncome: Scalars['String']['output'];
  salesReturns: Scalars['String']['output'];
  to: Scalars['String']['output'];
};

/** Orden de compra: compromiso con el proveedor; no mueve inventario, dinero ni contabilidad. */
export type PurchaseOrder = {
  __typename?: 'PurchaseOrder';
  approvedAt?: Maybe<Scalars['String']['output']>;
  approvedBy?: Maybe<Scalars['String']['output']>;
  closeReason?: Maybe<Scalars['String']['output']>;
  closedAt?: Maybe<Scalars['String']['output']>;
  closedBy?: Maybe<Scalars['String']['output']>;
  createdAt: Scalars['String']['output'];
  createdBy: Scalars['String']['output'];
  currency: Scalars['String']['output'];
  expectedDate?: Maybe<Scalars['String']['output']>;
  id: Scalars['ID']['output'];
  issueDate: Scalars['String']['output'];
  lines: Array<PurchaseOrderLine>;
  notes?: Maybe<Scalars['String']['output']>;
  number: Scalars['Int']['output'];
  /** DRAFT | APPROVED | PARTIALLY_RECEIVED | RECEIVED | CLOSED | CANCELLED */
  status: Scalars['String']['output'];
  subtotal: Scalars['String']['output'];
  supplierName?: Maybe<Scalars['String']['output']>;
  tax: Scalars['String']['output'];
  thirdPartyId: Scalars['ID']['output'];
  total: Scalars['String']['output'];
};

export type PurchaseOrderInput = {
  expectedDate?: InputMaybe<Scalars['String']['input']>;
  lines: Array<PurchaseOrderLineInput>;
  notes?: InputMaybe<Scalars['String']['input']>;
  thirdPartyId: Scalars['ID']['input'];
};

/** Línea de una orden de compra. Montos en pesos como texto decimal exacto. */
export type PurchaseOrderLine = {
  __typename?: 'PurchaseOrderLine';
  base: Scalars['String']['output'];
  description?: Maybe<Scalars['String']['output']>;
  id: Scalars['ID']['output'];
  lineNo: Scalars['Int']['output'];
  qtyInvoiced: Scalars['Int']['output'];
  qtyOrdered: Scalars['Int']['output'];
  qtyReceived: Scalars['Int']['output'];
  /** Impuesto estimado con el catálogo a la fecha de emisión; el real lo fija la factura. */
  tax: Scalars['String']['output'];
  taxCode?: Maybe<Scalars['String']['output']>;
  unitId: Scalars['ID']['output'];
  unitName?: Maybe<Scalars['String']['output']>;
  unitPrice: Scalars['String']['output'];
  /** PRODUCT | EXTRA */
  unitType: Scalars['String']['output'];
};

export type PurchaseOrderLineInput = {
  description?: InputMaybe<Scalars['String']['input']>;
  qty: Scalars['Int']['input'];
  taxCode?: InputMaybe<Scalars['String']['input']>;
  unitId: Scalars['ID']['input'];
  /** Precio unitario antes de impuestos, decimal en pesos (máximo 2 decimales). */
  unitPrice: Scalars['String']['input'];
  unitType: Scalars['String']['input'];
};

export type PurchaseOrderPage = {
  __typename?: 'PurchaseOrderPage';
  code?: Maybe<Scalars['String']['output']>;
  items: Array<PurchaseOrder>;
  message?: Maybe<Scalars['String']['output']>;
  success: Scalars['Boolean']['output'];
  total: Scalars['Int']['output'];
};

export type PurchaseOrderPayload = {
  __typename?: 'PurchaseOrderPayload';
  code?: Maybe<Scalars['String']['output']>;
  message?: Maybe<Scalars['String']['output']>;
  order?: Maybe<PurchaseOrder>;
  success: Scalars['Boolean']['output'];
};

export type PurchaseOrderSummary = {
  __typename?: 'PurchaseOrderSummary';
  approved: Scalars['Int']['output'];
  asOf: Scalars['String']['output'];
  cancelled: Scalars['Int']['output'];
  closed: Scalars['Int']['output'];
  draft: Scalars['Int']['output'];
  /** Aprobadas o parciales con fecha esperada anterior al día del comercio. */
  overdue: Scalars['Int']['output'];
  partiallyReceived: Scalars['Int']['output'];
  received: Scalars['Int']['output'];
  total: Scalars['Int']['output'];
};

export type PurchaseOrderSummaryPayload = {
  __typename?: 'PurchaseOrderSummaryPayload';
  code?: Maybe<Scalars['String']['output']>;
  message?: Maybe<Scalars['String']['output']>;
  success: Scalars['Boolean']['output'];
  summary?: Maybe<PurchaseOrderSummary>;
};

export type PurchaseResult = {
  __typename?: 'PurchaseResult';
  code?: Maybe<Scalars['String']['output']>;
  message?: Maybe<Scalars['String']['output']>;
  success: Scalars['Boolean']['output'];
};

export type PurchaseReturnPayload = {
  __typename?: 'PurchaseReturnPayload';
  code?: Maybe<Scalars['String']['output']>;
  cost?: Maybe<Scalars['String']['output']>;
  id?: Maybe<Scalars['ID']['output']>;
  message?: Maybe<Scalars['String']['output']>;
  number?: Maybe<Scalars['Int']['output']>;
  replayed?: Maybe<Scalars['Boolean']['output']>;
  success: Scalars['Boolean']['output'];
};

/** total = compras − notas crédito del periodo; purchases y credits son sus componentes. */
export type PurchaseTrendPayload = {
  __typename?: 'PurchaseTrendPayload';
  code?: Maybe<Scalars['String']['output']>;
  credits: Scalars['String']['output'];
  items: Array<PurchaseTrendPoint>;
  message?: Maybe<Scalars['String']['output']>;
  purchases: Scalars['String']['output'];
  success: Scalars['Boolean']['output'];
  total: Scalars['String']['output'];
};

export type PurchaseTrendPoint = {
  __typename?: 'PurchaseTrendPoint';
  credits: Scalars['String']['output'];
  date: Scalars['String']['output'];
  net: Scalars['String']['output'];
  purchases: Scalars['String']['output'];
};

export type Query = {
  __typename?: 'Query';
  ExtProductFoodsAll?: Maybe<Array<Maybe<ExtProductFood>>>;
  /** Complementos eliminados (borrado lógico) de un producto; se restauran con deleteExtraProduct(id, state: 0) */
  ExtProductFoodsDeleted?: Maybe<Array<Maybe<ExtProductFood>>>;
  /** Complementos de la tienda manejados por inventario y con existencias (manageStock = true, stock > 0) */
  ExtProductFoodsInStock?: Maybe<Array<Maybe<ExtProductFood>>>;
  ExtProductFoodsLogis?: Maybe<Array<Maybe<ExtProductFood>>>;
  /** Consulta todos los ExtProductFood */
  ExtProductFoodsOne?: Maybe<ExtProductFood>;
  /** Consulta todos los ExtProductFoodOptional */
  ExtProductFoodsOptionalAll?: Maybe<Array<Maybe<ExtProductFoodOptional>>>;
  /** Opciones (sub-opciones) eliminadas de un producto con el grupo al que pertenecían; se restauran con DeleteExtFoodSubsOptional(state: 0) */
  ExtProductFoodsOptionalDeleted?: Maybe<Array<Maybe<DeletedProductOption>>>;
  ExtProductFoodsOptionalOne?: Maybe<ExtProductFoodOptional>;
  /** Consulta todos los ExtSubProductFoodOptional */
  ExtProductFoodsSubOptionalAll?: Maybe<Array<Maybe<ExtProductFoodSubOptional>>>;
  ExtProductFoodsSubOptionalOne?: Maybe<ExtProductFoodSubOptional>;
  /** Chart of accounts with the concepts mapped to each account. */
  accountingAccounts: Array<AccountingAccount>;
  /** Consulta todas las áreas */
  areas?: Maybe<Array<Maybe<Area>>>;
  cashManagementContext: CashManagementContext;
  cashSchemaStatus: CashSchemaStatus;
  catProducts?: Maybe<Array<Maybe<CatProducts>>>;
  catProductsAll?: Maybe<Array<Maybe<CatProducts>>>;
  catProductsLogis?: Maybe<Array<Maybe<CatProducts>>>;
  catProductsOne?: Maybe<CatProducts>;
  /** Paginated category list scoped to the current context.restaurant tenant */
  catProductsPaginated: CategoryProductsPaginatedResult;
  /** Imágenes de un producto, complemento o categoría (ordenadas; la portada marcada) */
  catalogImages: Array<CatalogImage>;
  /** Consulta todas las ciudades de un departamento */
  cities?: Maybe<Array<Maybe<City>>>;
  /** Consulta todos los países */
  countries?: Maybe<Array<Maybe<Country>>>;
  currentNumber?: Maybe<Scalars['Int']['output']>;
  dashboardComponent?: Maybe<DashboardComponent>;
  dashboardComponents?: Maybe<Array<Maybe<DashboardComponent>>>;
  /** Consulta todos departamentos de un país */
  department?: Maybe<Array<Maybe<Department>>>;
  /** Consulta todos departamentos de un país */
  departments?: Maybe<Array<Maybe<Department>>>;
  devicePairingSettings: DevicePairingSettings;
  /** Resolves the downloadable file name for a completed, owned job. */
  downloadReport: ReportDownloadResponse;
  /** Actividades económicas (CIIU) disponibles para el registro de comercios */
  economicActivities: Array<EconomicActivity>;
  /** Perfil de un empleado visible en el comercio activo. */
  employee?: Maybe<EmployeeMember>;
  employeeAccessPreview: EmployeeAccessPreview;
  employeeAccessStatus: EmployeeAccessState;
  /** Historial del comercio activo. performedBy filtra por las acciones del empleado indicado. */
  employeeActivity: EmployeeActivityResponse;
  employeeCashSession?: Maybe<EmployeeCashSessionDetail>;
  employeeCashSessions: EmployeeCashSessionsPage;
  /** Información pública de una invitación (pantalla de aceptación). */
  employeeInvitationPreview: InvitationPreview;
  employeeInvitations: Array<EmployeeInvitation>;
  employeeSalesAnalytics: EmployeeSalesAnalytics;
  employees: EmployeeMembersResponse;
  evaluatePublishedRewardsChallenge: RewardsRuleSimulation;
  expense: ExpensePayload;
  expenseCategories: ExpenseCategoriesPayload;
  expenseSummary: ExpenseSummaryPayload;
  expenses: ExpensePagePayload;
  features?: Maybe<Array<Maybe<Feature>>>;
  /** Returns a single filter-config by its primary key. */
  filterConfig?: Maybe<FilterConfig>;
  /** Returns active filter configs, optionally scoped to a store. */
  filterConfigs: Array<FilterConfig>;
  /** Busca un producto ACTIVO por su código de barras dentro de la tienda actual. */
  findProductByBarcode?: Maybe<FindProductByBarcodeResult>;
  /** General ledger (libro mayor) of one account. */
  generalLedger: GeneralLedger;
  getAllAvailableProduct?: Maybe<Array<Maybe<AvailableProduct>>>;
  getAllCatStore?: Maybe<Array<Maybe<CatStore>>>;
  getAllCatStoreRecommended?: Maybe<Array<Maybe<CatStore>>>;
  getAllCities?: Maybe<Array<Maybe<City>>>;
  /** Listado paginado de clientes. status: active | inactive. sort: newest | oldest | name */
  getAllClients?: Maybe<ResponseClients>;
  getAllDepartments?: Maybe<Array<Maybe<Department>>>;
  getAllModules?: Maybe<Array<Maybe<Module>>>;
  getAllOrderStatusTypes?: Maybe<ResponseAllOrderStatusTypes>;
  getAllPaymentMethods?: Maybe<Array<Maybe<PaymentMethod>>>;
  /**
   * Sales of the session's store in a date range (today when no range is given).
   * Keyset paging: `first` (1–1000) rows, `after` = pCodeRef of the last row already received.
   * Without `first` at most 1000 rows are returned (never the whole history); the board uses getSalesStoreBoard.
   */
  getAllSalesStore?: Maybe<Array<Maybe<StoreOrders>>>;
  getAllShoppingCart?: Maybe<Array<Maybe<ShoppingCart>>>;
  getAllStore?: Maybe<Array<Maybe<Store>>>;
  getAllTags?: Maybe<ResponseAllTags>;
  getAreas?: Maybe<Array<Maybe<Area>>>;
  /** Returns the backend-owned, dynamic report catalog grouped by category. */
  getAvailableReports: ReportCatalogResponse;
  getCashMovements: Array<CashMovementView>;
  getCashRegisters: Array<CashRegisterView>;
  getCashSession: CashSessionView;
  getCashSessionReconciliation: CashSessionReconciliation;
  getCashSessions: Array<CashSessionView>;
  getCashUnlinkedSales: CashUnlinkedSales;
  getCatProductsWithProduct?: Maybe<CustomTotalAndCatProductsWithProduct>;
  getCatProductsWithProductClient?: Maybe<Array<Maybe<CatProductsWithProduct>>>;
  getCities?: Maybe<Array<Maybe<City>>>;
  getConfiguration?: Maybe<AppConfiguration>;
  getConfigurationEvents: Array<ConfigurationEvent>;
  getConfigurations: Array<AppConfiguration>;
  getCurrentCashSession?: Maybe<CashSessionView>;
  getDashboardMetricCatalog: Array<DashboardMetricDefinition>;
  /** dimension PRODUCT | CATEGORY; order PROFIT_DESC (por defecto) | PROFIT_ASC | MARGIN_ASC | MARGIN_DESC; limit 1–200 (50). */
  getDashboardProfitability: DashboardProfitability;
  getDashboardRecentOrders: DashboardRecentOrdersPage;
  getDashboardSalesByCategory: DashboardSalesByCategory;
  /** metrics ausente o vacío = comportamiento anterior (points[].metrics = [] y metrics = []). */
  getDashboardSalesTrend: DashboardSalesTrend;
  getDashboardSummary: DashboardSummary;
  getDashboardTopProducts: Array<DashboardTopProduct>;
  getDeliveryMethods: Array<DeliveryMethod>;
  /** Response for find one DeviceUser */
  getDeviceUser?: Maybe<DeviceUser>;
  /** Owner: every device and account of the store. Employee: only their own; with deviceId, only this browser. */
  getDeviceUsers?: Maybe<Array<Maybe<DeviceUser>>>;
  /** Latest refunds and cancellations of the store (requires cash audit permission). Optionally restricted to one sale (its financial history). */
  getFinancialActivity: Array<FinancialActivityItem>;
  getFinancialPaymentMethods: Array<CashPaymentMethodView>;
  getLocalBackendIp: Scalars['String']['output'];
  /** Listado paginado (en backend) de productos y complementos con inventario y existencias. */
  getManagedUnitsInStock?: Maybe<ResponseManagedUnitsInStock>;
  getMinPrice?: Maybe<Scalars['Float']['output']>;
  getOneCatStore?: Maybe<CatStore>;
  /** Consulta un cliente por id en cualquier estado (activo o inactivo) */
  getOneClients?: Maybe<Clients>;
  getOneCountry?: Maybe<Country>;
  getOneDepartment?: Maybe<Department>;
  getOneSalesStore?: Maybe<ResponseSalesStore>;
  getOneStoreSchedules?: Maybe<StoreSchedule>;
  getOneTags?: Maybe<TagsProduct>;
  getOrderBoardColumns: Array<OrderBoardColumn>;
  getOrderBoardHistory: OrderBoardHistoryPayload;
  /** Notes of a sale, newest first. */
  getOrderNotes: OrderNotesPayload;
  getOrderStatusTypeById?: Maybe<OrderStatusType>;
  getOrderWorkflow: OrderWorkflow;
  getPaymentMethod?: Maybe<PaymentMethod>;
  /** R-01: devoluciones externas pendientes del comercio (la más antigua primero, máx. 500). No vencen ni se confirman solas. */
  getPendingSaleRefunds: Array<PendingSaleRefund>;
  getPreviousCashFloat?: Maybe<PreviousCashFloat>;
  /** Consulta todos los productFood */
  getProductFoods?: Maybe<Array<Maybe<ProductFood>>>;
  /** Diagnóstico de rentabilidad de un producto; periodo por defecto: últimos 90 días. null si el producto no existe. */
  getProductProfitability?: Maybe<ProductProfitability>;
  /** Rentabilidad mensual de un producto (meses civiles del comercio, por defecto 6, máximo 12; el último es el mes en curso). Mismo motor que el diagnóstico. */
  getProductProfitabilityTrend: Array<ProductProfitabilityTrendPoint>;
  getProductSalesByMonth: ProductSalesByMonth;
  /** Returns the most recent report requests for the authenticated user. */
  getRecentReportRequests: ReportJobListResponse;
  getRefundCashOptions: Array<RefundCashOption>;
  getRefundSettlementLedger: RefundSettlementLedger;
  /** Returns the current status of an owned report job. */
  getReportJobStatus: ReportJobResponse;
  getResolvedConfiguration?: Maybe<ResolvedConfiguration>;
  /** Retrieves a role by its identifier or name. */
  getRole: Roles;
  /** Retrieves roles associated with the authenticated store. */
  getRoles?: Maybe<ResponseRoles>;
  getSaleCancellation: SaleCancellationView;
  /** Cancelaciones que requieren una acción (proveedor, nota crédito, confirmación, recuperación o revisión). */
  getSaleCancellationFollowUps: Array<SaleCancellationFollowUp>;
  getSaleCancellationLedger: RefundSettlementLedger;
  getSaleDelivery?: Maybe<SaleDelivery>;
  getSalePaymentEvidence: Array<SalePaymentEvidence>;
  getSaleRefundAccounting: SaleRefundAccounting;
  /** Devolución creada con esta llave de idempotencia en esa venta; null si no existe, es de otra venta o no es visible para el actor. Espera al request en curso de la venta (mismo candado) antes de responder. */
  getSaleRefundByKey?: Maybe<SaleRefundView>;
  getSaleRefundKardexAudit: SaleRefundKardexAudit;
  getSaleRefundPreview: SaleRefundPreview;
  getSaleRefunds: Array<SaleRefundView>;
  getSalesAmountToday: SalesAmountTodayResponse;
  getSalesIndicators: SalesIndicators;
  getSalesReconciliation: SalesReconciliationReport;
  /**
   * Orders board paged in SQL, global across the quarterly partitions. `counts` are exact for the
   * filters (per board column, plus `unclassified`); each entry of `pages` returns one page over a set
   * of columns (one column per board column; several or none = every column, for the list).
   * The range is required and is taken from the start of the first day to the end of the last one in the
   * store's zone. pageSize 1–100 (default 20), at most 32 pages per request.
   */
  getSalesStoreBoard?: Maybe<SalesBoard>;
  getSessionPaymentPolicy: CashSessionPaymentPolicy;
  getStockMovementWeeklyComparison?: Maybe<Array<Maybe<WeeklyStockChange>>>;
  getStockMovementsByDay: Array<StockMovementSummary>;
  getStore?: Maybe<Store>;
  getStoreSchedules?: Maybe<Array<Maybe<StoreSchedule>>>;
  /** Effective sales created today (store business day). */
  getTodaySales?: Maybe<Scalars['Int']['output']>;
  getTopProductsMovements?: Maybe<Array<Maybe<ProductMovement>>>;
  getTotalProductsInStock: Scalars['Int']['output'];
  getTotalProductsSold: Scalars['Int']['output'];
  getTotalSalesSold: Scalars['Int']['output'];
  /** Productos no rentables (pérdida, punto de equilibrio o margen bajo el objetivo) de mayor a menor pérdida; periodo por defecto: últimos 30 días. */
  getUnprofitableProducts: UnprofitableProducts;
  getUser?: Maybe<User>;
  getUserByEmail?: Maybe<User>;
  getcatProducts?: Maybe<Array<Maybe<CatProducts>>>;
  goodsReceipt: GoodsReceiptPayload;
  /** Kardex de la recepción: entrada, reverso y devoluciones previas a la factura. Las devoluciones con nota crédito no se incluyen: se consultan en la factura. */
  goodsReceiptMovements: GoodsReceiptMovementsPayload;
  /** search: número de recepción, número de OC o proveedor. from/to: fecha contable AAAA-MM-DD. sort: NUMBER | DATE | COST; direction: ASC | DESC. */
  goodsReceipts: GoodsReceiptsPayload;
  /** Indicadores con los mismos filtros de goodsReceipts, sin estado (cuenta cada estado). */
  goodsReceiptsSummary: GoodsReceiptsSummaryPayload;
  /** Where the committed units are: detail of what the viewer handles (or all with read_all / owner), summary of the rest. */
  inventoryCommitmentLocator: InventoryCommitmentLocator;
  /** Who commits a unit: open table tabs and their outstanding quantities. */
  inventoryCommitments: Array<InventoryCommitment>;
  inventoryEntryContext?: Maybe<InventoryEntryContext>;
  inventoryValuations: InventoryValuationsPayload;
  /** Journal (libro diario), newest first. Paginate with before = last number received. */
  journalEntries: Array<JournalEntry>;
  journalEntry?: Maybe<JournalEntry>;
  licenseCheckoutAttempt: LicenseCheckoutAttempt;
  /** Published POS plans (owner). */
  licensePlans: Array<LicensePlanPrice>;
  licenseStatus: LicenseStatus;
  /** The main computer (runs the server): always allowed; who signed in on it, most recent first. */
  mainComputer: MainComputer;
  module?: Maybe<Module>;
  modules?: Maybe<Array<Maybe<Module>>>;
  /** B-01: avisos de las cuentas de dinero al corte (sin sumar fondos pendientes al banco). Con accountId, solo esa cuenta. */
  moneyAlerts: Array<MoneyAlert>;
  /** Permisos efectivos en el comercio activo (null si no hay comercio activo). */
  myAccess?: Maybe<MyAccess>;
  /** Estado del usuario en el comercio activo: OWNER | ACTIVE | INVITED | SUSPENDED | REVOKED | NONE. */
  myAccessStatus: Scalars['String']['output'];
  /** Invitaciones pendientes para el correo verificado; devuelve la primera página para compatibilidad. */
  myPendingInvitations: Array<MyPendingInvitation>;
  /** Página de invitaciones con cursor por número de página. */
  myPendingInvitationsPage: MyPendingInvitationsPage;
  /** Comercios a los que el usuario puede ingresar. */
  myStores: Array<MyStore>;
  pairedDevices: Array<PairedDevice>;
  pendingReceiptLines: PendingReceiptLinesPayload;
  /** Órdenes en espera del comercio (por defecto PENDING e IN_PROGRESS). */
  pendingSales: Array<PendingSale>;
  /** Catálogo de vistas y acciones configurables en los roles. */
  permissionCatalog: PermissionCatalog;
  previewReceiptTicket: ReceiptTicketPreview;
  previewRewardsProgram: RewardsProgramPreview;
  printerOverview: PrinterOverview;
  /** Preview for the disable-product dialog: units in stock (product + extras) and units committed. Read-only. */
  productDisableImpact: ProductDisableImpact;
  productFoods?: Maybe<Array<Maybe<ProductFood>>>;
  productFoodsAll?: Maybe<ProductFoodsResultAll>;
  productFoodsLogis?: Maybe<Array<Maybe<ProductFood>>>;
  productFoodsOne?: Maybe<ProductFood>;
  productImport: ProductImportJobPayload;
  /** Filas fallidas en CSV, listas para corregir y volver a importar. */
  productImportFailedRows: ProductImportFile;
  /** Reporte final en CSV. */
  productImportReportFile: ProductImportFile;
  productImportRows: ProductImportRowPage;
  /** Plantilla con las categorías, proveedores e impuestos vigentes del comercio. */
  productImportTemplate: ProductImportFile;
  /** Historial de importaciones del comercio, más recientes primero. */
  productImports: ProductImportJobPage;
  /** Indicadores del catálogo: mismo conjunto que productFoodsAll con los mismos filtros, sin el de estado. */
  productInventorySummary: ProductInventorySummary;
  productRecipe?: Maybe<Recipe>;
  /** Latest inventory movements of a product (1–50, default 8), newest first. */
  productStockMovements: Array<ProductStockMovement>;
  /** Movimientos del kardex del producto agregados por mes de un año (zona del negocio). */
  productStockMovementsByMonth: Array<ProductStockMovementsMonth>;
  /** R2.07: historial de cambios fiscales del producto (más reciente primero). */
  productTaxChanges: ProductTaxChangePage;
  /** Estado de resultados (P&G) del periodo [from, to] (fechas contables YYYY-MM-DD). */
  profitAndLoss: ProfitAndLoss;
  purchaseOrder: PurchaseOrderPayload;
  /** Totales por estado antes de paginar, restringidos por búsqueda y proveedor. */
  purchaseOrderSummary: PurchaseOrderSummaryPayload;
  purchaseOrders: PurchaseOrderPage;
  purchaseTrend: PurchaseTrendPayload;
  quoteSaleDelivery: DeliveryQuote;
  quoteSaleRefund: SaleRefundQuote;
  quoteSaleRefundCash: SaleRefundCashQuote;
  /** Platform operators of the central authority only. */
  rewardsCampaignOperations: RewardsCampaignOperations;
  rewardsChallengeProgress?: Maybe<RewardsChallengeProgress>;
  rewardsChallengeVersions: Array<RewardsChallengeVersion>;
  rewardsChallenges: Array<RewardsChallenge>;
  rewardsCoinBalance: Scalars['Int']['output'];
  rewardsCoinGrants: Array<RewardsCoinGrant>;
  rewardsCoinHistory: Array<RewardsCoinEntry>;
  rewardsFeatureAccess: RewardsFeatureAccessState;
  rewardsMerchantLevel: RewardsMerchantLevel;
  rewardsProfile: RewardsProfile;
  rewardsProgramDraft: RewardsProgramDraft;
  rewardsRedemptionCatalog: Array<RewardsCatalogItem>;
  rewardsRedemptions: Array<RewardsRedemption>;
  rewardsSyncInstallations: Array<RewardsSyncInstallation>;
  rewardsWalletAccess: RewardsWalletAccess;
  rewardsXpBalance: Scalars['String']['output'];
  rewardsXpHistory: Array<RewardsXpEntry>;
  /** Consulta los tipos de vía activos */
  road?: Maybe<Array<Maybe<Road>>>;
  /** Busca municipios por nombre (sin tildes ni mayúsculas) o resuelve uno por su código DIVIPOLA (`code`). */
  searchMunicipalities: Array<Municipality>;
  simulateRewardsSalesRule: RewardsRuleSimulation;
  /** R7.01: productos cuyo stock no cuadra con la suma de su kardex (stock ≠ Σ delta). */
  stockReconciliation: Array<StockReconciliationRow>;
  /** Solo el propietario: perfil fiscal vigente y sus versiones. null si la tienda no tiene perfil legal */
  storeLegalProfile?: Maybe<StoreLegalProfileView>;
  /** Basics configured in the active store (first-run /setup). */
  storeSetupStatus: StoreSetupStatus;
  storeTables?: Maybe<Array<Maybe<StoreTable>>>;
  storeTaxProfile?: Maybe<StoreTaxProfile>;
  /** Contactos guardados y chats individuales del WhatsApp del comercio, marcando cuáles ya son clientes (requiere whatsapp:update y clients:create). No se almacenan. */
  storeWhatsappContacts: WhatsappContactsResult;
  subModule?: Maybe<SubModule>;
  subModules?: Maybe<Array<Maybe<SubModule>>>;
  supplierCreditNotes: SupplierCreditNotesPayload;
  supplierInvoice: SupplierInvoicePayload;
  supplierInvoiceSummary: SupplierInvoiceSummaryPayload;
  supplierInvoiceTaxPreview: SupplierInvoiceTaxPreviewPayload;
  /** search: número interno, documento del proveedor o proveedor (nombre, razón social, NIT). dueState: OVERDUE | DUE_SOON | CURRENT. accountingFrom/accountingTo: fecha contable AAAA-MM-DD inclusiva. sortBy: number | issueDate | dueDate | total | balance. */
  supplierInvoices: SupplierInvoicesPayload;
  /** bucket: CURRENT | OVERDUE | D1_30 | D31_60 | D61_90 | OVER_90 | ADVANCES | UNRECONCILED. search: nombre, nombre comercial o documento. */
  supplierPayables: SupplierPayablesPayload;
  supplierPayments: SupplierPaymentsPayload;
  /** Productos activos para asociar, paginados de 25 en 25. search vacío explora el catálogo en orden alfabético. */
  supplierProductCandidates: SupplierProductCandidatePage;
  /** Cantidad de artículos asociados por proveedor (hasta 200 identificadores por consulta). */
  supplierProductCounts: SupplierProductCountList;
  /** Por proveedor, o por unidad (unitType + unitId) para ver a quién se le compra. Sin limit devuelve hasta 500 filas; total cuenta todas las coincidencias. */
  supplierProducts: SupplierProductList;
  /** Every table of the store with its derived status and active tab (if any). */
  tableFloor: Array<FloorTable>;
  tableSession?: Maybe<TableSession>;
  /** Members who can take over a tab (owner + active employees whose role reads tables). Names only. */
  tableSessionAssignees: Array<TableAssignee>;
  /** Closed and cancelled tabs only (most recent first); filtered by table when given. */
  tableSessionHistory: Array<TableSession>;
  taxCategories: Array<TaxCategory>;
  taxProfileImpact: TaxProfileImpact;
  taxReport: TaxReport;
  /** Terceros activos (o archivados) por nombre, nombre comercial o documento. role: SUPPLIER | CUSTOMER. */
  thirdParties: ThirdPartyPage;
  thirdParty: ThirdPartyPayload;
  /** Historial de responsabilidades tributarias del tercero, de la más antigua a la más reciente. */
  thirdPartyTaxProfiles: ThirdPartyProfilesPayload;
  totalSales: TotalSalesResult;
  /** Trial balance (balance de comprobación) for a date range. */
  trialBalance: TrialBalance;
  typeFeatures?: Maybe<Array<Maybe<TypeFeature>>>;
  /** R4.01: productos sin categoría fiscal propia. */
  unclassifiedProducts: UnclassifiedProductsPage;
  /** Destinatarios para enviar desde el WhatsApp del comercio: clientes (requiere clients:read) o contactos de la sesión. limit por defecto 200, máximo 1000. No se almacenan. */
  whatsappRecipients: WhatsappRecipientsResult;
  /** Sesiones de WhatsApp que el usuario puede usar en el comercio activo. */
  whatsappSenders: Array<WhatsappSender>;
  /** Estado (y QR, si corresponde) de una sesión. */
  whatsappSession: WhatsappSender;
};


export type QueryExtProductFoodsAllArgs = {
  cId?: InputMaybe<Scalars['ID']['input']>;
  ctId?: InputMaybe<Scalars['ID']['input']>;
  dId?: InputMaybe<Scalars['ID']['input']>;
  max?: InputMaybe<Scalars['Int']['input']>;
  min?: InputMaybe<Scalars['Int']['input']>;
  pId?: InputMaybe<Scalars['ID']['input']>;
  search?: InputMaybe<Scalars['String']['input']>;
};


export type QueryExtProductFoodsDeletedArgs = {
  pId: Scalars['ID']['input'];
};


export type QueryExtProductFoodsLogisArgs = {
  cId?: InputMaybe<Scalars['ID']['input']>;
  ctId?: InputMaybe<Scalars['ID']['input']>;
  dId?: InputMaybe<Scalars['ID']['input']>;
  max?: InputMaybe<Scalars['Int']['input']>;
  min?: InputMaybe<Scalars['Int']['input']>;
  pId?: InputMaybe<Scalars['ID']['input']>;
  search?: InputMaybe<Scalars['String']['input']>;
};


export type QueryExtProductFoodsOneArgs = {
  cId?: InputMaybe<Scalars['ID']['input']>;
  ctId?: InputMaybe<Scalars['ID']['input']>;
  dId?: InputMaybe<Scalars['ID']['input']>;
  pId?: InputMaybe<Scalars['ID']['input']>;
};


export type QueryExtProductFoodsOptionalAllArgs = {
  cId?: InputMaybe<Scalars['ID']['input']>;
  ctId?: InputMaybe<Scalars['ID']['input']>;
  dId?: InputMaybe<Scalars['ID']['input']>;
  max?: InputMaybe<Scalars['Int']['input']>;
  min?: InputMaybe<Scalars['Int']['input']>;
  pId?: InputMaybe<Scalars['ID']['input']>;
  search?: InputMaybe<Scalars['String']['input']>;
};


export type QueryExtProductFoodsOptionalDeletedArgs = {
  pId: Scalars['ID']['input'];
};


export type QueryExtProductFoodsOptionalOneArgs = {
  cId?: InputMaybe<Scalars['ID']['input']>;
  ctId?: InputMaybe<Scalars['ID']['input']>;
  dId?: InputMaybe<Scalars['ID']['input']>;
  pId?: InputMaybe<Scalars['ID']['input']>;
};


export type QueryExtProductFoodsSubOptionalAllArgs = {
  cId?: InputMaybe<Scalars['ID']['input']>;
  ctId?: InputMaybe<Scalars['ID']['input']>;
  dId?: InputMaybe<Scalars['ID']['input']>;
  max?: InputMaybe<Scalars['Int']['input']>;
  min?: InputMaybe<Scalars['Int']['input']>;
  pId?: InputMaybe<Scalars['ID']['input']>;
  search?: InputMaybe<Scalars['String']['input']>;
};


export type QueryExtProductFoodsSubOptionalOneArgs = {
  cId?: InputMaybe<Scalars['ID']['input']>;
  ctId?: InputMaybe<Scalars['ID']['input']>;
  dId?: InputMaybe<Scalars['ID']['input']>;
  pId?: InputMaybe<Scalars['ID']['input']>;
};


export type QueryAreasArgs = {
  aId?: InputMaybe<Scalars['ID']['input']>;
  pId?: InputMaybe<Scalars['ID']['input']>;
  umId: Scalars['ID']['input'];
};


export type QueryCatProductsAllArgs = {
  cId?: InputMaybe<Scalars['ID']['input']>;
  carProId?: InputMaybe<Scalars['ID']['input']>;
  categories?: InputMaybe<Array<InputMaybe<Scalars['ID']['input']>>>;
  ctId?: InputMaybe<Scalars['ID']['input']>;
  dId?: InputMaybe<Scalars['ID']['input']>;
  desc?: InputMaybe<Array<InputMaybe<Scalars['String']['input']>>>;
  gender?: InputMaybe<Array<InputMaybe<Scalars['String']['input']>>>;
  max?: InputMaybe<Scalars['Int']['input']>;
  min?: InputMaybe<Scalars['Int']['input']>;
  search?: InputMaybe<Scalars['String']['input']>;
};


export type QueryCatProductsLogisArgs = {
  cId?: InputMaybe<Scalars['ID']['input']>;
  carProId?: InputMaybe<Scalars['ID']['input']>;
  ctId?: InputMaybe<Scalars['ID']['input']>;
  dId?: InputMaybe<Scalars['ID']['input']>;
  max?: InputMaybe<Scalars['Int']['input']>;
  min?: InputMaybe<Scalars['Int']['input']>;
  search?: InputMaybe<Scalars['String']['input']>;
};


export type QueryCatProductsOneArgs = {
  cId?: InputMaybe<Scalars['ID']['input']>;
  carProId?: InputMaybe<Scalars['ID']['input']>;
  ctId?: InputMaybe<Scalars['ID']['input']>;
  dId?: InputMaybe<Scalars['ID']['input']>;
};


export type QueryCatProductsPaginatedArgs = {
  cursor?: InputMaybe<Scalars['String']['input']>;
  max?: InputMaybe<Scalars['Int']['input']>;
  mode?: InputMaybe<Scalars['String']['input']>;
  pState?: InputMaybe<Scalars['Int']['input']>;
  page?: InputMaybe<Scalars['Int']['input']>;
  search?: InputMaybe<Scalars['String']['input']>;
};


export type QueryCatalogImagesArgs = {
  entityId: Scalars['ID']['input'];
  entityType: CatalogImageEntity;
};


export type QueryCitiesArgs = {
  dId: Scalars['ID']['input'];
};


export type QueryDashboardComponentArgs = {
  id: Scalars['ID']['input'];
};


export type QueryDepartmentsArgs = {
  cId: Scalars['ID']['input'];
};


export type QueryDownloadReportArgs = {
  jobId: Scalars['ID']['input'];
};


export type QueryEconomicActivitiesArgs = {
  search?: InputMaybe<Scalars['String']['input']>;
};


export type QueryEmployeeArgs = {
  eId: Scalars['ID']['input'];
};


export type QueryEmployeeAccessPreviewArgs = {
  token: Scalars['String']['input'];
};


export type QueryEmployeeAccessStatusArgs = {
  codeId: Scalars['ID']['input'];
};


export type QueryEmployeeActivityArgs = {
  eId?: InputMaybe<Scalars['ID']['input']>;
  max?: InputMaybe<Scalars['Int']['input']>;
  page?: InputMaybe<Scalars['Int']['input']>;
  performedBy?: InputMaybe<Scalars['Boolean']['input']>;
};


export type QueryEmployeeCashSessionArgs = {
  eId: Scalars['ID']['input'];
  page?: InputMaybe<Scalars['Int']['input']>;
  sessionId: Scalars['ID']['input'];
};


export type QueryEmployeeCashSessionsArgs = {
  eId: Scalars['ID']['input'];
  page?: InputMaybe<Scalars['Int']['input']>;
};


export type QueryEmployeeInvitationPreviewArgs = {
  token: Scalars['String']['input'];
};


export type QueryEmployeeInvitationsArgs = {
  eId?: InputMaybe<Scalars['ID']['input']>;
};


export type QueryEmployeeSalesAnalyticsArgs = {
  days: Scalars['Int']['input'];
  eId: Scalars['ID']['input'];
};


export type QueryEmployeesArgs = {
  max?: InputMaybe<Scalars['Int']['input']>;
  page?: InputMaybe<Scalars['Int']['input']>;
  search?: InputMaybe<Scalars['String']['input']>;
  status?: InputMaybe<EmployeeStatus>;
};


export type QueryEvaluatePublishedRewardsChallengeArgs = {
  endAt: Scalars['DateTime']['input'];
  id: Scalars['ID']['input'];
  startAt: Scalars['DateTime']['input'];
  version: Scalars['Int']['input'];
};


export type QueryExpenseArgs = {
  id: Scalars['ID']['input'];
};


export type QueryExpenseSummaryArgs = {
  from: Scalars['String']['input'];
  to: Scalars['String']['input'];
};


export type QueryExpensesArgs = {
  categoryKey?: InputMaybe<Scalars['String']['input']>;
  from?: InputMaybe<Scalars['String']['input']>;
  limit?: InputMaybe<Scalars['Int']['input']>;
  offset?: InputMaybe<Scalars['Int']['input']>;
  status?: InputMaybe<Scalars['String']['input']>;
  thirdPartyId?: InputMaybe<Scalars['ID']['input']>;
  to?: InputMaybe<Scalars['String']['input']>;
};


export type QueryFilterConfigArgs = {
  id: Scalars['ID']['input'];
};


export type QueryFilterConfigsArgs = {
  idStore?: InputMaybe<Scalars['String']['input']>;
};


export type QueryFindProductByBarcodeArgs = {
  ProBarCode: Scalars['String']['input'];
};


export type QueryGeneralLedgerArgs = {
  accountId: Scalars['ID']['input'];
  from?: InputMaybe<Scalars['String']['input']>;
  limit?: InputMaybe<Scalars['Int']['input']>;
  to?: InputMaybe<Scalars['String']['input']>;
};


export type QueryGetAllAvailableProductArgs = {
  pId?: InputMaybe<Scalars['ID']['input']>;
};


export type QueryGetAllCitiesArgs = {
  dId: Scalars['ID']['input'];
};


export type QueryGetAllClientsArgs = {
  cId?: InputMaybe<Scalars['ID']['input']>;
  ctId?: InputMaybe<Scalars['ID']['input']>;
  dId?: InputMaybe<Scalars['ID']['input']>;
  fromDate?: InputMaybe<Scalars['DateTime']['input']>;
  idStore?: InputMaybe<Scalars['ID']['input']>;
  max?: InputMaybe<Scalars['Int']['input']>;
  min?: InputMaybe<Scalars['Int']['input']>;
  page?: InputMaybe<Scalars['Int']['input']>;
  search?: InputMaybe<Scalars['String']['input']>;
  sort?: InputMaybe<Scalars['String']['input']>;
  status?: InputMaybe<Scalars['String']['input']>;
  toDate?: InputMaybe<Scalars['DateTime']['input']>;
  withCounts?: InputMaybe<Scalars['Boolean']['input']>;
};


export type QueryGetAllDepartmentsArgs = {
  cId: Scalars['ID']['input'];
};


export type QueryGetAllSalesStoreArgs = {
  after?: InputMaybe<Scalars['String']['input']>;
  cId?: InputMaybe<Scalars['ID']['input']>;
  channel?: InputMaybe<Scalars['Int']['input']>;
  ctId?: InputMaybe<Scalars['ID']['input']>;
  dId?: InputMaybe<Scalars['ID']['input']>;
  first?: InputMaybe<Scalars['Int']['input']>;
  fromDate?: InputMaybe<Scalars['String']['input']>;
  idStore?: InputMaybe<Scalars['ID']['input']>;
  max?: InputMaybe<Scalars['Int']['input']>;
  min?: InputMaybe<Scalars['Int']['input']>;
  pId?: InputMaybe<Scalars['ID']['input']>;
  search?: InputMaybe<Scalars['String']['input']>;
  tableId?: InputMaybe<Scalars['ID']['input']>;
  toDate?: InputMaybe<Scalars['String']['input']>;
};


export type QueryGetAllStoreArgs = {
  StoreName?: InputMaybe<Scalars['String']['input']>;
  id?: InputMaybe<Scalars['ID']['input']>;
  idStore?: InputMaybe<Scalars['ID']['input']>;
};


export type QueryGetAllTagsArgs = {
  idStore?: InputMaybe<Scalars['ID']['input']>;
};


export type QueryGetCashMovementsArgs = {
  after?: InputMaybe<Scalars['Int']['input']>;
  sessionId: Scalars['ID']['input'];
};


export type QueryGetCashSessionArgs = {
  id: Scalars['ID']['input'];
};


export type QueryGetCashSessionReconciliationArgs = {
  sessionId: Scalars['ID']['input'];
};


export type QueryGetCashSessionsArgs = {
  before?: InputMaybe<Scalars['ID']['input']>;
};


export type QueryGetCashUnlinkedSalesArgs = {
  sessionId: Scalars['ID']['input'];
};


export type QueryGetCatProductsWithProductArgs = {
  cId?: InputMaybe<Scalars['ID']['input']>;
  carProId?: InputMaybe<Scalars['ID']['input']>;
  categories?: InputMaybe<Array<InputMaybe<Scalars['ID']['input']>>>;
  ctId?: InputMaybe<Scalars['ID']['input']>;
  dId?: InputMaybe<Scalars['ID']['input']>;
  desc?: InputMaybe<Array<InputMaybe<Scalars['String']['input']>>>;
  gender?: InputMaybe<Array<InputMaybe<Scalars['String']['input']>>>;
  max?: InputMaybe<Scalars['Int']['input']>;
  min?: InputMaybe<Scalars['Int']['input']>;
  productName?: InputMaybe<Scalars['String']['input']>;
  search?: InputMaybe<Scalars['String']['input']>;
};


export type QueryGetCatProductsWithProductClientArgs = {
  cId?: InputMaybe<Scalars['ID']['input']>;
  carProId?: InputMaybe<Scalars['ID']['input']>;
  categories?: InputMaybe<Array<InputMaybe<Scalars['ID']['input']>>>;
  ctId?: InputMaybe<Scalars['ID']['input']>;
  dId?: InputMaybe<Scalars['ID']['input']>;
  desc?: InputMaybe<Array<InputMaybe<Scalars['String']['input']>>>;
  gender?: InputMaybe<Array<InputMaybe<Scalars['String']['input']>>>;
  idStore?: InputMaybe<Scalars['ID']['input']>;
  max?: InputMaybe<Scalars['Int']['input']>;
  min?: InputMaybe<Scalars['Int']['input']>;
  search?: InputMaybe<Scalars['String']['input']>;
};


export type QueryGetConfigurationArgs = {
  componentName: Scalars['String']['input'];
  key: Scalars['String']['input'];
  scope: ConfigurationScope;
};


export type QueryGetConfigurationEventsArgs = {
  componentName?: InputMaybe<Scalars['String']['input']>;
  key?: InputMaybe<Scalars['String']['input']>;
  limit?: InputMaybe<Scalars['Int']['input']>;
  offset?: InputMaybe<Scalars['Int']['input']>;
  scope: ConfigurationScope;
};


export type QueryGetConfigurationsArgs = {
  componentName?: InputMaybe<Scalars['String']['input']>;
  limit?: InputMaybe<Scalars['Int']['input']>;
  offset?: InputMaybe<Scalars['Int']['input']>;
  scope: ConfigurationScope;
  search?: InputMaybe<Scalars['String']['input']>;
};


export type QueryGetCurrentCashSessionArgs = {
  registerId: Scalars['ID']['input'];
};


export type QueryGetDashboardProfitabilityArgs = {
  dimension: Scalars['String']['input'];
  filter?: InputMaybe<DashboardFilterInput>;
  limit?: InputMaybe<Scalars['Int']['input']>;
  offset?: InputMaybe<Scalars['Int']['input']>;
  order?: InputMaybe<Scalars['String']['input']>;
};


export type QueryGetDashboardRecentOrdersArgs = {
  filter?: InputMaybe<DashboardFilterInput>;
};


export type QueryGetDashboardSalesByCategoryArgs = {
  filter?: InputMaybe<DashboardFilterInput>;
};


export type QueryGetDashboardSalesTrendArgs = {
  filter?: InputMaybe<DashboardFilterInput>;
  metrics?: InputMaybe<Array<Scalars['String']['input']>>;
};


export type QueryGetDashboardSummaryArgs = {
  filter?: InputMaybe<DashboardFilterInput>;
};


export type QueryGetDashboardTopProductsArgs = {
  filter?: InputMaybe<DashboardFilterInput>;
};


export type QueryGetDeliveryMethodsArgs = {
  includeInactive?: InputMaybe<Scalars['Boolean']['input']>;
};


export type QueryGetDeviceUserArgs = {
  DeviceUserName?: InputMaybe<Scalars['String']['input']>;
  id?: InputMaybe<Scalars['ID']['input']>;
};


export type QueryGetDeviceUsersArgs = {
  deviceId?: InputMaybe<Scalars['String']['input']>;
};


export type QueryGetFinancialActivityArgs = {
  limit?: InputMaybe<Scalars['Int']['input']>;
  saleReference?: InputMaybe<Scalars['String']['input']>;
};


export type QueryGetManagedUnitsInStockArgs = {
  page?: InputMaybe<Scalars['Int']['input']>;
  pageSize?: InputMaybe<Scalars['Int']['input']>;
  search?: InputMaybe<Scalars['String']['input']>;
};


export type QueryGetMinPriceArgs = {
  idStore?: InputMaybe<Scalars['ID']['input']>;
};


export type QueryGetOneCatStoreArgs = {
  catStore?: InputMaybe<Scalars['ID']['input']>;
};


export type QueryGetOneClientsArgs = {
  cliId?: InputMaybe<Scalars['ID']['input']>;
};


export type QueryGetOneCountryArgs = {
  cId?: InputMaybe<Scalars['ID']['input']>;
};


export type QueryGetOneDepartmentArgs = {
  dId?: InputMaybe<Scalars['ID']['input']>;
};


export type QueryGetOneSalesStoreArgs = {
  pCodeRef?: InputMaybe<Scalars['String']['input']>;
};


export type QueryGetOneStoreSchedulesArgs = {
  idStore?: InputMaybe<Scalars['ID']['input']>;
  schDay?: InputMaybe<Scalars['Int']['input']>;
  schState?: InputMaybe<Scalars['Int']['input']>;
};


export type QueryGetOneTagsArgs = {
  idStore?: InputMaybe<Scalars['ID']['input']>;
};


export type QueryGetOrderBoardHistoryArgs = {
  pCodeRef: Scalars['String']['input'];
  page?: InputMaybe<Scalars['Int']['input']>;
  pageSize?: InputMaybe<Scalars['Int']['input']>;
};


export type QueryGetOrderNotesArgs = {
  pCodeRef: Scalars['String']['input'];
};


export type QueryGetOrderStatusTypeByIdArgs = {
  idStatus: Scalars['ID']['input'];
};


export type QueryGetPaymentMethodArgs = {
  payId: Scalars['ID']['input'];
};


export type QueryGetPendingSaleRefundsArgs = {
  limit?: InputMaybe<Scalars['Int']['input']>;
};


export type QueryGetPreviousCashFloatArgs = {
  registerId: Scalars['ID']['input'];
};


export type QueryGetProductProfitabilityArgs = {
  filter?: InputMaybe<DashboardFilterInput>;
  productId: Scalars['ID']['input'];
};


export type QueryGetProductProfitabilityTrendArgs = {
  months?: InputMaybe<Scalars['Int']['input']>;
  productId: Scalars['ID']['input'];
};


export type QueryGetProductSalesByMonthArgs = {
  productId: Scalars['ID']['input'];
  timezone?: InputMaybe<Scalars['String']['input']>;
  year?: InputMaybe<Scalars['Int']['input']>;
};


export type QueryGetRecentReportRequestsArgs = {
  limit?: InputMaybe<Scalars['Int']['input']>;
};


export type QueryGetRefundCashOptionsArgs = {
  defaultDisposition?: InputMaybe<SaleRefundDisposition>;
  items?: InputMaybe<Array<SaleRefundLineInput>>;
  saleReference: Scalars['String']['input'];
  scope: SaleRefundScope;
};


export type QueryGetRefundSettlementLedgerArgs = {
  from: Scalars['String']['input'];
  to: Scalars['String']['input'];
};


export type QueryGetReportJobStatusArgs = {
  jobId: Scalars['ID']['input'];
};


export type QueryGetResolvedConfigurationArgs = {
  componentName: Scalars['String']['input'];
  key: Scalars['String']['input'];
};


export type QueryGetRoleArgs = {
  idRole?: InputMaybe<Scalars['ID']['input']>;
  name?: InputMaybe<Scalars['String']['input']>;
};


export type QueryGetRolesArgs = {
  cId?: InputMaybe<Scalars['ID']['input']>;
  ctId?: InputMaybe<Scalars['ID']['input']>;
  dId?: InputMaybe<Scalars['ID']['input']>;
  fromDate?: InputMaybe<Scalars['DateTime']['input']>;
  idStore?: InputMaybe<Scalars['ID']['input']>;
  includeInactive?: InputMaybe<Scalars['Boolean']['input']>;
  max?: InputMaybe<Scalars['Int']['input']>;
  min?: InputMaybe<Scalars['Int']['input']>;
  page?: InputMaybe<Scalars['Int']['input']>;
  search?: InputMaybe<Scalars['String']['input']>;
  toDate?: InputMaybe<Scalars['DateTime']['input']>;
};


export type QueryGetSaleCancellationArgs = {
  saleReference: Scalars['String']['input'];
};


export type QueryGetSaleCancellationFollowUpsArgs = {
  limit?: InputMaybe<Scalars['Int']['input']>;
};


export type QueryGetSaleCancellationLedgerArgs = {
  from: Scalars['String']['input'];
  to: Scalars['String']['input'];
};


export type QueryGetSaleDeliveryArgs = {
  saleReference: Scalars['String']['input'];
};


export type QueryGetSalePaymentEvidenceArgs = {
  saleReference: Scalars['String']['input'];
};


export type QueryGetSaleRefundAccountingArgs = {
  saleReference: Scalars['String']['input'];
};


export type QueryGetSaleRefundByKeyArgs = {
  idempotencyKey: Scalars['String']['input'];
  saleReference: Scalars['String']['input'];
};


export type QueryGetSaleRefundKardexAuditArgs = {
  refundId: Scalars['ID']['input'];
};


export type QueryGetSaleRefundPreviewArgs = {
  saleReference: Scalars['String']['input'];
};


export type QueryGetSaleRefundsArgs = {
  saleReference: Scalars['String']['input'];
};


export type QueryGetSalesIndicatorsArgs = {
  asOf?: InputMaybe<SalesIndicatorsAsOf>;
  filter?: InputMaybe<DashboardFilterInput>;
};


export type QueryGetSalesReconciliationArgs = {
  channel?: InputMaybe<Scalars['Int']['input']>;
  from: Scalars['String']['input'];
  to: Scalars['String']['input'];
};


export type QueryGetSalesStoreBoardArgs = {
  channel?: InputMaybe<Scalars['Int']['input']>;
  fromDate: Scalars['String']['input'];
  pageSize?: InputMaybe<Scalars['Int']['input']>;
  pages: Array<SalesBoardPageInput>;
  search?: InputMaybe<Scalars['String']['input']>;
  sort?: InputMaybe<SalesBoardSort>;
  tableId?: InputMaybe<Scalars['ID']['input']>;
  toDate: Scalars['String']['input'];
};


export type QueryGetSessionPaymentPolicyArgs = {
  sessionId: Scalars['ID']['input'];
};


export type QueryGetStockMovementsByDayArgs = {
  filter?: InputMaybe<DashboardFilterInput>;
};


export type QueryGetStoreArgs = {
  StoreName?: InputMaybe<Scalars['String']['input']>;
  id?: InputMaybe<Scalars['ID']['input']>;
  idStore?: InputMaybe<Scalars['ID']['input']>;
};


export type QueryGetStoreSchedulesArgs = {
  idStore?: InputMaybe<Scalars['ID']['input']>;
  schDay?: InputMaybe<Scalars['Int']['input']>;
  schState?: InputMaybe<Scalars['Int']['input']>;
};


export type QueryGetUnprofitableProductsArgs = {
  filter?: InputMaybe<DashboardFilterInput>;
  limit?: InputMaybe<Scalars['Int']['input']>;
};


export type QueryGetUserArgs = {
  email?: InputMaybe<Scalars['String']['input']>;
  id?: InputMaybe<Scalars['ID']['input']>;
  userName?: InputMaybe<Scalars['String']['input']>;
};


export type QueryGetUserByEmailArgs = {
  email: Scalars['String']['input'];
};


export type QueryGoodsReceiptArgs = {
  id: Scalars['ID']['input'];
};


export type QueryGoodsReceiptMovementsArgs = {
  id: Scalars['ID']['input'];
};


export type QueryGoodsReceiptsArgs = {
  direction?: InputMaybe<Scalars['String']['input']>;
  from?: InputMaybe<Scalars['String']['input']>;
  limit?: InputMaybe<Scalars['Int']['input']>;
  offset?: InputMaybe<Scalars['Int']['input']>;
  pendingInvoice?: InputMaybe<Scalars['Boolean']['input']>;
  purchaseOrderId?: InputMaybe<Scalars['ID']['input']>;
  search?: InputMaybe<Scalars['String']['input']>;
  sort?: InputMaybe<Scalars['String']['input']>;
  status?: InputMaybe<Scalars['String']['input']>;
  thirdPartyId?: InputMaybe<Scalars['ID']['input']>;
  to?: InputMaybe<Scalars['String']['input']>;
};


export type QueryGoodsReceiptsSummaryArgs = {
  from?: InputMaybe<Scalars['String']['input']>;
  pendingInvoice?: InputMaybe<Scalars['Boolean']['input']>;
  purchaseOrderId?: InputMaybe<Scalars['ID']['input']>;
  search?: InputMaybe<Scalars['String']['input']>;
  thirdPartyId?: InputMaybe<Scalars['ID']['input']>;
  to?: InputMaybe<Scalars['String']['input']>;
};


export type QueryInventoryCommitmentLocatorArgs = {
  unitId: Scalars['ID']['input'];
  unitType: Scalars['String']['input'];
};


export type QueryInventoryCommitmentsArgs = {
  unitId: Scalars['ID']['input'];
  unitType: Scalars['String']['input'];
};


export type QueryInventoryEntryContextArgs = {
  unitId: Scalars['ID']['input'];
  unitType?: InputMaybe<Scalars['String']['input']>;
};


export type QueryInventoryValuationsArgs = {
  units: Array<InventoryUnitInput>;
};


export type QueryJournalEntriesArgs = {
  before?: InputMaybe<Scalars['Int']['input']>;
  from?: InputMaybe<Scalars['String']['input']>;
  limit?: InputMaybe<Scalars['Int']['input']>;
  saleReference?: InputMaybe<Scalars['String']['input']>;
  sourceId?: InputMaybe<Scalars['String']['input']>;
  to?: InputMaybe<Scalars['String']['input']>;
};


export type QueryJournalEntryArgs = {
  id: Scalars['ID']['input'];
};


export type QueryLicenseCheckoutAttemptArgs = {
  attemptId: Scalars['ID']['input'];
};


export type QueryMoneyAlertsArgs = {
  accountId?: InputMaybe<Scalars['ID']['input']>;
  to?: InputMaybe<Scalars['String']['input']>;
};


export type QueryMyPendingInvitationsPageArgs = {
  max?: InputMaybe<Scalars['Int']['input']>;
  page?: InputMaybe<Scalars['Int']['input']>;
};


export type QueryPendingReceiptLinesArgs = {
  thirdPartyId: Scalars['ID']['input'];
};


export type QueryPendingSalesArgs = {
  limit?: InputMaybe<Scalars['Int']['input']>;
  search?: InputMaybe<Scalars['String']['input']>;
  statuses?: InputMaybe<Array<Scalars['String']['input']>>;
};


export type QueryPreviewReceiptTicketArgs = {
  draft?: InputMaybe<ReceiptTemplateDraft>;
  printer?: InputMaybe<Scalars['String']['input']>;
};


export type QueryPreviewRewardsProgramArgs = {
  definitionJson: Scalars['String']['input'];
};


export type QueryProductDisableImpactArgs = {
  pId: Scalars['ID']['input'];
};


export type QueryProductFoodsAllArgs = {
  cId?: InputMaybe<Scalars['ID']['input']>;
  categories?: InputMaybe<Array<InputMaybe<Scalars['ID']['input']>>>;
  ctId?: InputMaybe<Scalars['ID']['input']>;
  dId?: InputMaybe<Scalars['ID']['input']>;
  desc?: InputMaybe<Array<InputMaybe<Scalars['String']['input']>>>;
  fromDate?: InputMaybe<Scalars['DateTime']['input']>;
  gender?: InputMaybe<Array<InputMaybe<Scalars['String']['input']>>>;
  max?: InputMaybe<Scalars['Int']['input']>;
  min?: InputMaybe<Scalars['Int']['input']>;
  orderBy?: InputMaybe<Array<InputMaybe<Scalars['String']['input']>>>;
  pId?: InputMaybe<Scalars['ID']['input']>;
  pState?: InputMaybe<Scalars['Int']['input']>;
  page?: InputMaybe<Scalars['Int']['input']>;
  priceMax?: InputMaybe<Scalars['Float']['input']>;
  priceMin?: InputMaybe<Scalars['Float']['input']>;
  search?: InputMaybe<Scalars['String']['input']>;
  stockStatus?: InputMaybe<ProductInventoryFilter>;
  taxUnclassified?: InputMaybe<Scalars['Boolean']['input']>;
  toDate?: InputMaybe<Scalars['DateTime']['input']>;
};


export type QueryProductFoodsLogisArgs = {
  cId?: InputMaybe<Scalars['ID']['input']>;
  ctId?: InputMaybe<Scalars['ID']['input']>;
  dId?: InputMaybe<Scalars['ID']['input']>;
  max?: InputMaybe<Scalars['Int']['input']>;
  min?: InputMaybe<Scalars['Int']['input']>;
  pId?: InputMaybe<Scalars['ID']['input']>;
  search?: InputMaybe<Scalars['String']['input']>;
};


export type QueryProductFoodsOneArgs = {
  cId?: InputMaybe<Scalars['ID']['input']>;
  ctId?: InputMaybe<Scalars['ID']['input']>;
  dId?: InputMaybe<Scalars['ID']['input']>;
  pId?: InputMaybe<Scalars['ID']['input']>;
};


export type QueryProductImportArgs = {
  id: Scalars['ID']['input'];
};


export type QueryProductImportFailedRowsArgs = {
  jobId: Scalars['ID']['input'];
};


export type QueryProductImportReportFileArgs = {
  jobId: Scalars['ID']['input'];
};


export type QueryProductImportRowsArgs = {
  filter?: InputMaybe<ProductImportRowFilter>;
  jobId: Scalars['ID']['input'];
  limit?: InputMaybe<Scalars['Int']['input']>;
  offset?: InputMaybe<Scalars['Int']['input']>;
};


export type QueryProductImportTemplateArgs = {
  format: ProductImportTemplateFormat;
};


export type QueryProductImportsArgs = {
  limit?: InputMaybe<Scalars['Int']['input']>;
  offset?: InputMaybe<Scalars['Int']['input']>;
};


export type QueryProductInventorySummaryArgs = {
  categories?: InputMaybe<Array<InputMaybe<Scalars['ID']['input']>>>;
  search?: InputMaybe<Scalars['String']['input']>;
  taxUnclassified?: InputMaybe<Scalars['Boolean']['input']>;
};


export type QueryProductRecipeArgs = {
  productId: Scalars['ID']['input'];
};


export type QueryProductStockMovementsArgs = {
  limit?: InputMaybe<Scalars['Int']['input']>;
  pId: Scalars['ID']['input'];
};


export type QueryProductStockMovementsByMonthArgs = {
  pId: Scalars['ID']['input'];
  timezone?: InputMaybe<Scalars['String']['input']>;
  year?: InputMaybe<Scalars['Int']['input']>;
};


export type QueryProductTaxChangesArgs = {
  max?: InputMaybe<Scalars['Int']['input']>;
  pId: Scalars['ID']['input'];
  page?: InputMaybe<Scalars['Int']['input']>;
};


export type QueryProfitAndLossArgs = {
  from: Scalars['String']['input'];
  to: Scalars['String']['input'];
};


export type QueryPurchaseOrderArgs = {
  id: Scalars['ID']['input'];
};


export type QueryPurchaseOrderSummaryArgs = {
  search?: InputMaybe<Scalars['String']['input']>;
  thirdPartyId?: InputMaybe<Scalars['ID']['input']>;
};


export type QueryPurchaseOrdersArgs = {
  limit?: InputMaybe<Scalars['Int']['input']>;
  offset?: InputMaybe<Scalars['Int']['input']>;
  overdueOnly?: InputMaybe<Scalars['Boolean']['input']>;
  search?: InputMaybe<Scalars['String']['input']>;
  status?: InputMaybe<Scalars['String']['input']>;
  thirdPartyId?: InputMaybe<Scalars['ID']['input']>;
};


export type QueryPurchaseTrendArgs = {
  from: Scalars['String']['input'];
  thirdPartyId?: InputMaybe<Scalars['ID']['input']>;
  to: Scalars['String']['input'];
};


export type QueryQuoteSaleDeliveryArgs = {
  input: QuoteSaleDeliveryInput;
};


export type QueryQuoteSaleRefundArgs = {
  input: SaleRefundQuoteInput;
};


export type QueryQuoteSaleRefundCashArgs = {
  input: SaleRefundCashQuoteInput;
};


export type QueryRewardsChallengeProgressArgs = {
  id: Scalars['ID']['input'];
  month: Scalars['String']['input'];
};


export type QueryRewardsChallengeVersionsArgs = {
  id: Scalars['ID']['input'];
};


export type QueryRewardsXpHistoryArgs = {
  limit?: InputMaybe<Scalars['Int']['input']>;
};


export type QuerySearchMunicipalitiesArgs = {
  code?: InputMaybe<Scalars['String']['input']>;
  limit?: InputMaybe<Scalars['Int']['input']>;
  search?: InputMaybe<Scalars['String']['input']>;
};


export type QuerySimulateRewardsSalesRuleArgs = {
  endAt: Scalars['DateTime']['input'];
  ruleJson: Scalars['String']['input'];
  startAt: Scalars['DateTime']['input'];
};


export type QuerySupplierCreditNotesArgs = {
  invoiceId: Scalars['ID']['input'];
};


export type QuerySupplierInvoiceArgs = {
  id: Scalars['ID']['input'];
};


export type QuerySupplierInvoiceSummaryArgs = {
  asOf?: InputMaybe<Scalars['String']['input']>;
  dueSoonDays?: InputMaybe<Scalars['Int']['input']>;
};


export type QuerySupplierInvoiceTaxPreviewArgs = {
  input: SupplierInvoiceTaxPreviewInput;
};


export type QuerySupplierInvoicesArgs = {
  accountingFrom?: InputMaybe<Scalars['String']['input']>;
  accountingTo?: InputMaybe<Scalars['String']['input']>;
  dueState?: InputMaybe<Scalars['String']['input']>;
  limit?: InputMaybe<Scalars['Int']['input']>;
  offset?: InputMaybe<Scalars['Int']['input']>;
  onlyOpen?: InputMaybe<Scalars['Boolean']['input']>;
  purchaseOrderId?: InputMaybe<Scalars['ID']['input']>;
  search?: InputMaybe<Scalars['String']['input']>;
  sortBy?: InputMaybe<Scalars['String']['input']>;
  sortDir?: InputMaybe<Scalars['String']['input']>;
  status?: InputMaybe<Scalars['String']['input']>;
  thirdPartyId?: InputMaybe<Scalars['ID']['input']>;
};


export type QuerySupplierPayablesArgs = {
  asOf?: InputMaybe<Scalars['String']['input']>;
  bucket?: InputMaybe<Scalars['String']['input']>;
  limit?: InputMaybe<Scalars['Int']['input']>;
  offset?: InputMaybe<Scalars['Int']['input']>;
  search?: InputMaybe<Scalars['String']['input']>;
  thirdPartyId?: InputMaybe<Scalars['ID']['input']>;
};


export type QuerySupplierPaymentsArgs = {
  limit?: InputMaybe<Scalars['Int']['input']>;
  offset?: InputMaybe<Scalars['Int']['input']>;
  thirdPartyId?: InputMaybe<Scalars['ID']['input']>;
};


export type QuerySupplierProductCandidatesArgs = {
  after?: InputMaybe<Scalars['String']['input']>;
  categoryId?: InputMaybe<Scalars['ID']['input']>;
  mode?: InputMaybe<SupplierProductSearchMode>;
  search: Scalars['String']['input'];
  thirdPartyId: Scalars['ID']['input'];
};


export type QuerySupplierProductCountsArgs = {
  thirdPartyIds: Array<Scalars['ID']['input']>;
};


export type QuerySupplierProductsArgs = {
  limit?: InputMaybe<Scalars['Int']['input']>;
  offset?: InputMaybe<Scalars['Int']['input']>;
  search?: InputMaybe<Scalars['String']['input']>;
  thirdPartyId?: InputMaybe<Scalars['ID']['input']>;
  unitId?: InputMaybe<Scalars['ID']['input']>;
  unitIds?: InputMaybe<Array<Scalars['ID']['input']>>;
  unitType?: InputMaybe<Scalars['String']['input']>;
};


export type QueryTableSessionArgs = {
  sessionId: Scalars['ID']['input'];
};


export type QueryTableSessionHistoryArgs = {
  limit?: InputMaybe<Scalars['Int']['input']>;
  tableId?: InputMaybe<Scalars['ID']['input']>;
};


export type QueryTaxProfileImpactArgs = {
  change: TaxProfileChangeInput;
};


export type QueryTaxReportArgs = {
  from: Scalars['DateTime']['input'];
  to: Scalars['DateTime']['input'];
};


export type QueryThirdPartiesArgs = {
  limit?: InputMaybe<Scalars['Int']['input']>;
  offset?: InputMaybe<Scalars['Int']['input']>;
  paymentTerm?: InputMaybe<Scalars['String']['input']>;
  role?: InputMaybe<Scalars['String']['input']>;
  search?: InputMaybe<Scalars['String']['input']>;
  sortBy?: InputMaybe<Scalars['String']['input']>;
  sortDirection?: InputMaybe<Scalars['String']['input']>;
  status?: InputMaybe<Scalars['String']['input']>;
  taxFlag?: InputMaybe<Scalars['String']['input']>;
};


export type QueryThirdPartyArgs = {
  id: Scalars['ID']['input'];
};


export type QueryThirdPartyTaxProfilesArgs = {
  thirdPartyId: Scalars['ID']['input'];
};


export type QueryTrialBalanceArgs = {
  from?: InputMaybe<Scalars['String']['input']>;
  to?: InputMaybe<Scalars['String']['input']>;
};


export type QueryUnclassifiedProductsArgs = {
  max?: InputMaybe<Scalars['Int']['input']>;
  page?: InputMaybe<Scalars['Int']['input']>;
};


export type QueryWhatsappRecipientsArgs = {
  limit?: InputMaybe<Scalars['Int']['input']>;
  search?: InputMaybe<Scalars['String']['input']>;
  source: WhatsappRecipientSource;
};


export type QueryWhatsappSessionArgs = {
  id: Scalars['ID']['input'];
};

export type QuoteSaleDeliveryInput = {
  customerFee?: InputMaybe<Scalars['String']['input']>;
  expectedRevision?: InputMaybe<Scalars['Int']['input']>;
  methodId: Scalars['ID']['input'];
  providerCost?: InputMaybe<Scalars['String']['input']>;
  providerName?: InputMaybe<Scalars['String']['input']>;
  providerRef?: InputMaybe<Scalars['String']['input']>;
};

export type ReceiptPreviewLine = {
  __typename?: 'ReceiptPreviewLine';
  alignment: Scalars['String']['output'];
  bold: Scalars['Boolean']['output'];
  doubleHeight: Scalars['Boolean']['output'];
  image?: Maybe<Scalars['String']['output']>;
  imageWidthDots?: Maybe<Scalars['Int']['output']>;
  kind: Scalars['String']['output'];
  lines?: Maybe<Scalars['Int']['output']>;
  text?: Maybe<Scalars['String']['output']>;
};

export type ReceiptTemplateDraft = {
  receiptCopies?: InputMaybe<Scalars['Int']['input']>;
  receiptDensity?: InputMaybe<Scalars['String']['input']>;
  receiptDivider?: InputMaybe<Scalars['String']['input']>;
  receiptFooter?: InputMaybe<Scalars['String']['input']>;
  receiptHeader?: InputMaybe<Scalars['String']['input']>;
  receiptPaperSize?: InputMaybe<Scalars['String']['input']>;
  receiptShowClient?: InputMaybe<Scalars['Boolean']['input']>;
  receiptShowLogo?: InputMaybe<Scalars['Boolean']['input']>;
  receiptShowQr?: InputMaybe<Scalars['Boolean']['input']>;
  receiptShowUnitPrice?: InputMaybe<Scalars['Boolean']['input']>;
};

export type ReceiptTemplateSettings = {
  __typename?: 'ReceiptTemplateSettings';
  receiptCopies: Scalars['Int']['output'];
  receiptDensity: Scalars['String']['output'];
  receiptDivider: Scalars['String']['output'];
  receiptFooter: Scalars['String']['output'];
  receiptHeader: Scalars['String']['output'];
  receiptPaperSize: Scalars['String']['output'];
  receiptShowClient: Scalars['Boolean']['output'];
  receiptShowLogo: Scalars['Boolean']['output'];
  receiptShowQr: Scalars['Boolean']['output'];
  receiptShowUnitPrice: Scalars['Boolean']['output'];
};

export type ReceiptTicketPreview = {
  __typename?: 'ReceiptTicketPreview';
  lines: Array<ReceiptPreviewLine>;
  settings: ReceiptTemplateSettings;
  width: Scalars['Int']['output'];
};

export type Recipe = {
  __typename?: 'Recipe';
  complete: Scalars['Boolean']['output'];
  /** Costo estimado al promedio vigente; null si algún insumo no tiene costo */
  cost?: Maybe<Scalars['String']['output']>;
  createdAt: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  lines: Array<RecipeLine>;
  productId: Scalars['ID']['output'];
  version: Scalars['Int']['output'];
};

export type RecipeLine = {
  __typename?: 'RecipeLine';
  cost?: Maybe<Scalars['String']['output']>;
  ingredientId: Scalars['ID']['output'];
  ingredientName: Scalars['String']['output'];
  /** Cantidad entera en la unidad del insumo (g, ml, unidad) */
  qty: Scalars['Int']['output'];
  unitCost?: Maybe<Scalars['String']['output']>;
};

export type RecipeLineInput = {
  ingredientId: Scalars['ID']['input'];
  qty: Scalars['Int']['input'];
};

export type RecipePayload = {
  __typename?: 'RecipePayload';
  code?: Maybe<Scalars['String']['output']>;
  message?: Maybe<Scalars['String']['output']>;
  recipe?: Maybe<Recipe>;
  success: Scalars['Boolean']['output'];
};

/** R7.10: reclasifica saldo de cargos por clasificar (2815) con un asiento de ajuste. */
export type ReclassifyUnclassifiedChargesInput = {
  /** Decimal exacto, p. ej. "5000.00". */
  amount: Scalars['String']['input'];
  idempotencyKey: Scalars['String']['input'];
  reason: Scalars['String']['input'];
  /** DELIVERY_REVENUE | THIRD_PARTY_PAYABLE | TIPS_PAYABLE */
  target: Scalars['String']['input'];
};

export type ReconciliationCalculated = {
  __typename?: 'ReconciliationCalculated';
  courtesy?: Maybe<Scalars['String']['output']>;
  discount?: Maybe<Scalars['String']['output']>;
  extras?: Maybe<Scalars['String']['output']>;
  gross?: Maybe<Scalars['String']['output']>;
  net?: Maybe<Scalars['String']['output']>;
  payable?: Maybe<Scalars['String']['output']>;
};

export type ReconciliationGroup = {
  __typename?: 'ReconciliationGroup';
  absoluteDelta: Scalars['String']['output'];
  classifiedCheckoutTotal: Scalars['String']['output'];
  classifiedCustomerTotal: Scalars['String']['output'];
  classifiedDeliveryRevenue: Scalars['String']['output'];
  classifiedExternalCharge: Scalars['String']['output'];
  classifiedMerchandiseNet: Scalars['String']['output'];
  classifiedMerchantCost: Scalars['String']['output'];
  classifiedMerchantRevenue: Scalars['String']['output'];
  classifiedSales: Scalars['Int']['output'];
  classifiedThirdPartyPayable: Scalars['String']['output'];
  classifiedTip: Scalars['String']['output'];
  compared: Scalars['Int']['output'];
  comparedRecorded: Scalars['String']['output'];
  delta: Scalars['String']['output'];
  expected: Scalars['String']['output'];
  headerCount: Scalars['Int']['output'];
  key: Scalars['String']['output'];
  knownCostSales: Scalars['Int']['output'];
  label: Scalars['String']['output'];
  matched: Scalars['Int']['output'];
  mismatch: Scalars['Int']['output'];
  overRecorded: Scalars['String']['output'];
  paymentWarnings: Scalars['Int']['output'];
  recordedCount: Scalars['Int']['output'];
  recordedDelivery: Scalars['String']['output'];
  recordedDiscount: Scalars['String']['output'];
  recordedGross: Scalars['String']['output'];
  recordedNet: Scalars['String']['output'];
  recordedPayable: Scalars['String']['output'];
  recordedTip: Scalars['String']['output'];
  sales: Scalars['Int']['output'];
  unclassifiedRecordedCount: Scalars['Int']['output'];
  unclassifiedRecordedPayable: Scalars['String']['output'];
  unclassifiedSales: Scalars['Int']['output'];
  underRecorded: Scalars['String']['output'];
  unverifiable: Scalars['Int']['output'];
};

export type ReconciliationPaymentAudit = {
  __typename?: 'ReconciliationPaymentAudit';
  appliedMinor: Scalars['String']['output'];
  cashPostingVerification: Scalars['String']['output'];
  confirmed: Scalars['Int']['output'];
  differenceMinor?: Maybe<Scalars['String']['output']>;
  issues: Array<Scalars['String']['output']>;
  paymentVerification: Scalars['String']['output'];
  postingIssues: Array<Scalars['String']['output']>;
  refundMinor: Scalars['String']['output'];
  refundPhysicalMinor: Scalars['String']['output'];
  roundingMinor: Scalars['String']['output'];
  settledMinor: Scalars['String']['output'];
};

export type ReconciliationRecorded = {
  __typename?: 'ReconciliationRecorded';
  change?: Maybe<Scalars['String']['output']>;
  delivery?: Maybe<Scalars['String']['output']>;
  discount?: Maybe<Scalars['String']['output']>;
  gross?: Maybe<Scalars['String']['output']>;
  net?: Maybe<Scalars['String']['output']>;
  payable?: Maybe<Scalars['String']['output']>;
  tip?: Maybe<Scalars['String']['output']>;
};

export type ReconciliationRow = {
  __typename?: 'ReconciliationRow';
  calculated?: Maybe<ReconciliationCalculated>;
  comparisonTrusted: Scalars['Boolean']['output'];
  createdAt: Scalars['String']['output'];
  day: Scalars['String']['output'];
  deliveryIssues: Array<Scalars['String']['output']>;
  deliveryVerified: Scalars['Boolean']['output'];
  delta?: Maybe<Scalars['String']['output']>;
  id: Scalars['ID']['output'];
  issues: Array<Scalars['String']['output']>;
  payId?: Maybe<Scalars['ID']['output']>;
  paymentAudit: ReconciliationPaymentAudit;
  paymentIssues: Array<Scalars['String']['output']>;
  paymentKind: Scalars['String']['output'];
  paymentName: Scalars['String']['output'];
  recorded: ReconciliationRecorded;
  reference: Scalars['String']['output'];
  settlement?: Maybe<ReconciliationSettlement>;
  status: ReconciliationStatus;
};

export type ReconciliationSettlement = {
  __typename?: 'ReconciliationSettlement';
  checkoutTotal: Scalars['String']['output'];
  classification: Scalars['String']['output'];
  currency: Scalars['String']['output'];
  customerFee?: Maybe<Scalars['String']['output']>;
  customerTotal?: Maybe<Scalars['String']['output']>;
  deliveryRevenue?: Maybe<Scalars['String']['output']>;
  externalCharge?: Maybe<Scalars['String']['output']>;
  merchandiseNet: Scalars['String']['output'];
  merchantCost?: Maybe<Scalars['String']['output']>;
  merchantRevenue?: Maybe<Scalars['String']['output']>;
  mode?: Maybe<Scalars['String']['output']>;
  policyVersion?: Maybe<Scalars['Int']['output']>;
  posCharge: Scalars['String']['output'];
  thirdPartyPayable?: Maybe<Scalars['String']['output']>;
  tip: Scalars['String']['output'];
};

export enum ReconciliationStatus {
  Matched = 'MATCHED',
  Mismatch = 'MISMATCH',
  Unverifiable = 'UNVERIFIABLE'
}

export type ReconciliationSummary = {
  __typename?: 'ReconciliationSummary';
  absoluteDelta: Scalars['String']['output'];
  classifiedCheckoutTotal: Scalars['String']['output'];
  classifiedCustomerTotal: Scalars['String']['output'];
  classifiedDeliveryRevenue: Scalars['String']['output'];
  classifiedExternalCharge: Scalars['String']['output'];
  classifiedMerchandiseNet: Scalars['String']['output'];
  classifiedMerchantCost: Scalars['String']['output'];
  classifiedMerchantRevenue: Scalars['String']['output'];
  classifiedSales: Scalars['Int']['output'];
  classifiedThirdPartyPayable: Scalars['String']['output'];
  classifiedTip: Scalars['String']['output'];
  compared: Scalars['Int']['output'];
  comparedRecorded: Scalars['String']['output'];
  delta: Scalars['String']['output'];
  expected: Scalars['String']['output'];
  headerCount: Scalars['Int']['output'];
  knownCostSales: Scalars['Int']['output'];
  matched: Scalars['Int']['output'];
  mismatch: Scalars['Int']['output'];
  overRecorded: Scalars['String']['output'];
  paymentWarnings: Scalars['Int']['output'];
  recordedCount: Scalars['Int']['output'];
  recordedDelivery: Scalars['String']['output'];
  recordedDiscount: Scalars['String']['output'];
  recordedGross: Scalars['String']['output'];
  recordedNet: Scalars['String']['output'];
  recordedPayable: Scalars['String']['output'];
  recordedTip: Scalars['String']['output'];
  sales: Scalars['Int']['output'];
  unclassifiedRecordedCount: Scalars['Int']['output'];
  unclassifiedRecordedPayable: Scalars['String']['output'];
  unclassifiedSales: Scalars['Int']['output'];
  underRecorded: Scalars['String']['output'];
  unverifiable: Scalars['Int']['output'];
};

export type RecordCashMovementInput = {
  /** R7.02: obligatorio en SUPPLIER_PAYMENT: OPERATING_EXPENSES (gasto) | SUPPLIER_ADVANCES (anticipo). */
  accountingConcept?: InputMaybe<Scalars['String']['input']>;
  amount: Scalars['String']['input'];
  idempotencyKey: Scalars['String']['input'];
  reason: Scalars['String']['input'];
  reference?: InputMaybe<Scalars['String']['input']>;
  sessionId: Scalars['ID']['input'];
  type: CashManualMovementType;
};

export type RecountCashCloseInput = {
  confirmedZero?: InputMaybe<Scalars['Boolean']['input']>;
  details: Array<CashDenominationInput>;
  idempotencyKey: Scalars['String']['input'];
  reason: Scalars['String']['input'];
  sessionId: Scalars['ID']['input'];
  version: Scalars['Int']['input'];
};

export type RecoverStuckSaleCancellationInput = {
  operationId: Scalars['ID']['input'];
  reason: Scalars['String']['input'];
};

export type RedeemEmployeeAccessInput = {
  claim?: InputMaybe<Scalars['String']['input']>;
  code?: InputMaybe<Scalars['String']['input']>;
  method: EmployeeAccessMethod;
  password?: InputMaybe<Scalars['String']['input']>;
  token: Scalars['String']['input'];
};

export type RedeemEmployeeAccessResponse = {
  __typename?: 'RedeemEmployeeAccessResponse';
  expiresAt: Scalars['DateTime']['output'];
  hasPassword: Scalars['Boolean']['output'];
  idStore: Scalars['ID']['output'];
  /** Solo tras verificar el correo y si la cuenta aún no tiene contraseña. */
  passwordSetupToken?: Maybe<Scalars['String']['output']>;
  storeName: Scalars['String']['output'];
  /** Token de la sesión temporal (sin refresh token). */
  token: Scalars['String']['output'];
  user: EmployeeAccessUser;
};

export enum RefundCashIneligibleReason {
  Insufficient = 'INSUFFICIENT',
  NotOpen = 'NOT_OPEN',
  NotOwner = 'NOT_OWNER',
  NotRepresentable = 'NOT_REPRESENTABLE'
}

/** Caja no cerrada del comercio candidata a entregar el efectivo de una devolución. */
export type RefundCashOption = {
  __typename?: 'RefundCashOption';
  balanceAfterMinor?: Maybe<Scalars['String']['output']>;
  /** Efectivo exacto a entregar con la unidad de esta caja. */
  cashMinor: Scalars['String']['output'];
  eligible: Scalars['Boolean']['output'];
  /** Solo para el operador de la caja y fuera de conteo ciego. */
  expectedBalanceMinor?: Maybe<Scalars['String']['output']>;
  reason?: Maybe<RefundCashIneligibleReason>;
  registerId: Scalars['ID']['output'];
  registerName?: Maybe<Scalars['String']['output']>;
  sessionId: Scalars['ID']['output'];
  /** Si el saldo esperado alcanza; null en cajas ajenas o no abiertas. */
  sufficient?: Maybe<Scalars['Boolean']['output']>;
};

export type RefundSettlementAudit = {
  __typename?: 'RefundSettlementAudit';
  accountingVerified: Scalars['Boolean']['output'];
  amountMinor: Scalars['String']['output'];
  confirmedAt: Scalars['String']['output'];
  issues: Array<Scalars['String']['output']>;
  paymentId?: Maybe<Scalars['ID']['output']>;
  paymentKind: Scalars['String']['output'];
  providerVerified: Scalars['Boolean']['output'];
  refundId: Scalars['ID']['output'];
  requestedAt: Scalars['String']['output'];
  saleId: Scalars['ID']['output'];
  saleReference: Scalars['String']['output'];
};

export type RefundSettlementLedger = {
  __typename?: 'RefundSettlementLedger';
  currency: Scalars['String']['output'];
  from: Scalars['String']['output'];
  rows: Array<RefundSettlementAudit>;
  summary: RefundSettlementSummary;
  timezone: Scalars['String']['output'];
  to: Scalars['String']['output'];
};

export type RefundSettlementSummary = {
  __typename?: 'RefundSettlementSummary';
  confirmedCount: Scalars['Int']['output'];
  confirmedVerifiedMinor: Scalars['String']['output'];
  excludedUnverifiedMinor: Scalars['String']['output'];
  unverifiedCount: Scalars['Int']['output'];
};

export type RegisterBannerResponse = {
  __typename?: 'RegisterBannerResponse';
  message: Scalars['String']['output'];
  success: Scalars['Boolean']['output'];
};

export type RegisterCancellationCreditNoteInput = {
  documentReference: Scalars['String']['input'];
  /** Fecha de emisión (ISO 8601, no futura). */
  issuedAt: Scalars['String']['input'];
  operationId: Scalars['ID']['input'];
};

export type RegisterInventoryEntryInput = {
  idempotencyKey: Scalars['String']['input'];
  /** Required for COUNT. */
  note?: InputMaybe<Scalars['String']['input']>;
  origin: InventoryEntryOrigin;
  /** Cost per unit. Required for OPENING, optional for PRODUCTION and for units without a known cost. */
  unitCost?: InputMaybe<Scalars['String']['input']>;
  unitId: Scalars['ID']['input'];
  /** PRODUCT (default) or EXTRA. */
  unitType?: InputMaybe<Scalars['String']['input']>;
  /** Units that enter (not the resulting stock). */
  units: Scalars['Int']['input'];
};

export type RegisterInventoryEntryResult = {
  __typename?: 'RegisterInventoryEntryResult';
  code?: Maybe<Scalars['String']['output']>;
  message: Scalars['String']['output'];
  origin?: Maybe<Scalars['String']['output']>;
  replayed?: Maybe<Scalars['Boolean']['output']>;
  stock?: Maybe<Scalars['Int']['output']>;
  success: Scalars['Boolean']['output'];
  unitCost?: Maybe<Scalars['String']['output']>;
  unitId?: Maybe<Scalars['ID']['output']>;
  unitType?: Maybe<Scalars['String']['output']>;
  units?: Maybe<Scalars['Int']['output']>;
  value?: Maybe<Scalars['String']['output']>;
};

export type ReleaseAnomalousCommitmentsInput = {
  dryRun?: InputMaybe<Scalars['Boolean']['input']>;
  unitId: Scalars['ID']['input'];
  unitType: Scalars['String']['input'];
};

export type ReleaseAnomalousCommitmentsResult = {
  __typename?: 'ReleaseAnomalousCommitmentsResult';
  code?: Maybe<Scalars['String']['output']>;
  dryRun: Scalars['Boolean']['output'];
  message: Scalars['String']['output'];
  origins: Array<ReleasedAnomalyOrigin>;
  released: Scalars['Int']['output'];
  success: Scalars['Boolean']['output'];
};

export type ReleasedAnomalyOrigin = {
  __typename?: 'ReleasedAnomalyOrigin';
  anomaly: Scalars['String']['output'];
  outstanding: Scalars['Int']['output'];
  source: Scalars['String']['output'];
};

/** A catalog category grouping its reports. */
export type ReportCatalogCategory = {
  __typename?: 'ReportCatalogCategory';
  category: Scalars['String']['output'];
  label: Scalars['String']['output'];
  reports: Array<ReportDefinition>;
};

/** Response for the report catalog query. */
export type ReportCatalogResponse = {
  __typename?: 'ReportCatalogResponse';
  categories: Array<ReportCatalogCategory>;
  message?: Maybe<Scalars['String']['output']>;
  success: Scalars['Boolean']['output'];
};

/** A report available in the catalog. */
export type ReportDefinition = {
  __typename?: 'ReportDefinition';
  availableFields: Array<ReportFieldDefinition>;
  category: Scalars['String']['output'];
  description: Scalars['String']['output'];
  disabledReason?: Maybe<Scalars['String']['output']>;
  enabled: Scalars['Boolean']['output'];
  filters: Array<ReportFilterDefinition>;
  id: Scalars['ID']['output'];
  name: Scalars['String']['output'];
  supportedFormats: Array<ReportFormat>;
  supportsMultipleSelection: Scalars['Boolean']['output'];
};

/** Response resolving a downloadable report file. */
export type ReportDownloadResponse = {
  __typename?: 'ReportDownloadResponse';
  fileName?: Maybe<Scalars['String']['output']>;
  message?: Maybe<Scalars['String']['output']>;
  mimeType?: Maybe<Scalars['String']['output']>;
  success: Scalars['Boolean']['output'];
};

/** Standard error entry (matches the project-wide shape). */
export type ReportErrorEntry = {
  __typename?: 'ReportErrorEntry';
  message?: Maybe<Scalars['String']['output']>;
  path?: Maybe<Scalars['String']['output']>;
  type?: Maybe<Scalars['String']['output']>;
};

/** Per-report filter values (JSON object keyed by report id). */
export type ReportExportInput = {
  endDate: Scalars['String']['input'];
  filters?: InputMaybe<Scalars['JSON']['input']>;
  format: ReportFormat;
  reportIds: Array<Scalars['String']['input']>;
  startDate: Scalars['String']['input'];
  timezone?: InputMaybe<Scalars['String']['input']>;
};

/** Describes a column produced by a report. */
export type ReportFieldDefinition = {
  __typename?: 'ReportFieldDefinition';
  key: Scalars['String']['output'];
  label: Scalars['String']['output'];
  type: Scalars['String']['output'];
};

/** Definition of a dynamic filter available for a report. */
export type ReportFilterDefinition = {
  __typename?: 'ReportFilterDefinition';
  key: Scalars['String']['output'];
  label: Scalars['String']['output'];
  multiple: Scalars['Boolean']['output'];
  options?: Maybe<Array<ReportFilterOption>>;
  type: Scalars['String']['output'];
};

/** A selectable value for a dynamic report filter. */
export type ReportFilterOption = {
  __typename?: 'ReportFilterOption';
  label: Scalars['String']['output'];
  value: Scalars['String']['output'];
};

/** Export file format for a report request. */
export enum ReportFormat {
  Csv = 'CSV',
  Xlsx = 'XLSX'
}

/** A persisted report job (one export request). */
export type ReportJob = {
  __typename?: 'ReportJob';
  attempts: Scalars['Int']['output'];
  createdAt: Scalars['String']['output'];
  durationMs?: Maybe<Scalars['Int']['output']>;
  endDate: Scalars['String']['output'];
  errorMessage?: Maybe<Scalars['String']['output']>;
  expiresAt?: Maybe<Scalars['String']['output']>;
  fileName?: Maybe<Scalars['String']['output']>;
  fileSize?: Maybe<Scalars['Int']['output']>;
  finishedAt?: Maybe<Scalars['String']['output']>;
  format: ReportFormat;
  id: Scalars['ID']['output'];
  mimeType?: Maybe<Scalars['String']['output']>;
  progress: Scalars['Int']['output'];
  recordsProcessed?: Maybe<Scalars['Int']['output']>;
  reportIds: Array<Scalars['String']['output']>;
  stage?: Maybe<Scalars['String']['output']>;
  startDate: Scalars['String']['output'];
  startedAt?: Maybe<Scalars['String']['output']>;
  status: Scalars['String']['output'];
  timezone: Scalars['String']['output'];
};

/** Response listing recent report jobs. */
export type ReportJobListResponse = {
  __typename?: 'ReportJobListResponse';
  jobs: Array<ReportJob>;
  message?: Maybe<Scalars['String']['output']>;
  success: Scalars['Boolean']['output'];
};

/** Response wrapping a single report job. */
export type ReportJobResponse = {
  __typename?: 'ReportJobResponse';
  errors?: Maybe<Array<ReportErrorEntry>>;
  job?: Maybe<ReportJob>;
  message?: Maybe<Scalars['String']['output']>;
  success: Scalars['Boolean']['output'];
};

export type RequestCancellationManualReviewInput = {
  details: Scalars['String']['input'];
  idempotencyKey: Scalars['String']['input'];
  reason: Scalars['String']['input'];
  saleReference: Scalars['String']['input'];
};

export type RequestFullSaleCancellationInput = {
  cashSessionId?: InputMaybe<Scalars['ID']['input']>;
  disposition: SaleCancellationDisposition;
  /** Efectivo cotizado (quoteSaleRefundCash) que vio el cajero; si cambió, se rechaza sin mover dinero. */
  expectedCashMinor?: InputMaybe<Scalars['String']['input']>;
  idempotencyKey: Scalars['String']['input'];
  lineDispositions?: InputMaybe<Array<SaleCancellationLineDispositionInput>>;
  reason: Scalars['String']['input'];
  /** Propina + domicilio que el operador confirmó que NO se devuelven (= excludedChargesMinor). Obligatorio si la venta los tiene. */
  retainedChargesMinor?: InputMaybe<Scalars['String']['input']>;
  saleReference: Scalars['String']['input'];
};

export type RequestSaleRefundInput = {
  cashSessionId?: InputMaybe<Scalars['ID']['input']>;
  defaultDisposition?: InputMaybe<SaleRefundDisposition>;
  /** Efectivo cotizado (quoteSaleRefundCash) que vio el cajero; si cambió, la devolución se rechaza. */
  expectedCashMinor?: InputMaybe<Scalars['String']['input']>;
  idempotencyKey: Scalars['String']['input'];
  items?: InputMaybe<Array<SaleRefundLineInput>>;
  reason: Scalars['String']['input'];
  saleReference: Scalars['String']['input'];
  scope: SaleRefundScope;
};

export type ResolvedConfiguration = {
  __typename?: 'ResolvedConfiguration';
  componentName: Scalars['String']['output'];
  key: Scalars['String']['output'];
  sourceScope: ConfigurationScope;
  updatedAt?: Maybe<Scalars['String']['output']>;
  value?: Maybe<Scalars['JSON']['output']>;
  version: Scalars['Int']['output'];
};

/** Response global */
export type Response = {
  __typename?: 'Response';
  errors?: Maybe<Array<Maybe<Errors>>>;
  message?: Maybe<Scalars['String']['output']>;
  success?: Maybe<Scalars['Boolean']['output']>;
};

export type ResponseAllOrderStatusTypes = {
  __typename?: 'ResponseAllOrderStatusTypes';
  data?: Maybe<Array<Maybe<OrderStatusType>>>;
  errors?: Maybe<Array<Maybe<Errors>>>;
  message?: Maybe<Scalars['String']['output']>;
  pagination?: Maybe<Pagination>;
  success?: Maybe<Scalars['Boolean']['output']>;
};

/** Respuesta de la petición de los clientes */
export type ResponseAllTags = {
  __typename?: 'ResponseAllTags';
  data?: Maybe<Array<Maybe<TagsProduct>>>;
  errors?: Maybe<Array<Maybe<Errors>>>;
  message?: Maybe<Scalars['String']['output']>;
  pagination?: Maybe<Pagination>;
  success?: Maybe<Scalars['Boolean']['output']>;
};

export type ResponseAvailableProduct = {
  __typename?: 'ResponseAvailableProduct';
  data?: Maybe<Array<Maybe<AvailableProduct>>>;
  errors?: Maybe<Array<Maybe<Errors>>>;
  message?: Maybe<Scalars['String']['output']>;
  success?: Maybe<Scalars['Boolean']['output']>;
};

export type ResponseCategoryProduct = {
  __typename?: 'ResponseCategoryProduct';
  data?: Maybe<CatProducts>;
  errors?: Maybe<Array<Maybe<Errors>>>;
  message?: Maybe<Scalars['String']['output']>;
  success?: Maybe<Scalars['Boolean']['output']>;
};

export type ResponseCategoryProductImage = {
  __typename?: 'ResponseCategoryProductImage';
  data?: Maybe<CategoryProductImage>;
  message: Scalars['String']['output'];
  success: Scalars['Boolean']['output'];
};

/** Respuesta de la petición del cliente */
export type ResponseClient = {
  __typename?: 'ResponseClient';
  data?: Maybe<Clients>;
  errors?: Maybe<Array<Maybe<Errors>>>;
  message?: Maybe<Scalars['String']['output']>;
  success?: Maybe<Scalars['Boolean']['output']>;
};

/** Respuesta de la petición de los clientes */
export type ResponseClients = {
  __typename?: 'ResponseClients';
  counts?: Maybe<ClientStatusCounts>;
  data?: Maybe<Array<Maybe<Clients>>>;
  errors?: Maybe<Array<Maybe<Errors>>>;
  message?: Maybe<Scalars['String']['output']>;
  pagination?: Maybe<Pagination>;
  success?: Maybe<Scalars['Boolean']['output']>;
};

export type ResponseDashboardComponent = {
  __typename?: 'ResponseDashboardComponent';
  data?: Maybe<DashboardComponent>;
  errors?: Maybe<Array<Maybe<Errors>>>;
  id?: Maybe<Scalars['ID']['output']>;
  message?: Maybe<Scalars['String']['output']>;
  success?: Maybe<Scalars['Boolean']['output']>;
};

export type ResponseExtProduct = {
  __typename?: 'ResponseExtProduct';
  data?: Maybe<Array<Maybe<ExtProductFood>>>;
  errors?: Maybe<Array<Maybe<Errors>>>;
  message?: Maybe<Scalars['String']['output']>;
  success?: Maybe<Scalars['Boolean']['output']>;
};

export type ResponseExtProductFoodSubOptional = {
  __typename?: 'ResponseExtProductFoodSubOptional';
  data?: Maybe<ExtProductFoodSubOptional>;
  errors?: Maybe<Array<Maybe<Errors>>>;
  message?: Maybe<Scalars['String']['output']>;
  success?: Maybe<Scalars['Boolean']['output']>;
};

export type ResponseExtraProductImage = {
  __typename?: 'ResponseExtraProductImage';
  data?: Maybe<ExtraProductImage>;
  message: Scalars['String']['output'];
  success: Scalars['Boolean']['output'];
};

/** Respuesta de la petición de la meta del día */
export type ResponseGoal = {
  __typename?: 'ResponseGoal';
  data?: Maybe<GoalData>;
  message?: Maybe<Scalars['String']['output']>;
  success?: Maybe<Scalars['Boolean']['output']>;
};

export type ResponseManageStock = {
  __typename?: 'ResponseManageStock';
  /** INVENTORY_COST_REQUIRED: the units would enter without cost into a product that has one. */
  code?: Maybe<Scalars['String']['output']>;
  data?: Maybe<ManageStockProduct>;
  message?: Maybe<Scalars['String']['output']>;
  success?: Maybe<Scalars['Boolean']['output']>;
};

export type ResponseManagedUnitsInStock = {
  __typename?: 'ResponseManagedUnitsInStock';
  data?: Maybe<Array<Maybe<ManagedUnit>>>;
  message?: Maybe<Scalars['String']['output']>;
  pagination?: Maybe<ManagedUnitsPagination>;
  success?: Maybe<Scalars['Boolean']['output']>;
};

export type ResponseMessageImageProduct = {
  __typename?: 'ResponseMessageImageProduct';
  data?: Maybe<IResponseData>;
  errors?: Maybe<Array<Maybe<Errors>>>;
  message?: Maybe<Scalars['String']['output']>;
  success?: Maybe<Scalars['Boolean']['output']>;
};

export type ResponseOrderStatusType = {
  __typename?: 'ResponseOrderStatusType';
  data?: Maybe<OrderStatusType>;
  errors?: Maybe<Array<Maybe<Errors>>>;
  message?: Maybe<Scalars['String']['output']>;
  success?: Maybe<Scalars['Boolean']['output']>;
};

export type ResponseProduct = {
  __typename?: 'ResponseProduct';
  data?: Maybe<ProductFood>;
  errors?: Maybe<Array<Maybe<Errors>>>;
  message?: Maybe<Scalars['String']['output']>;
  success?: Maybe<Scalars['Boolean']['output']>;
};

/** Paginated response for retrieving roles. */
export type ResponseRoles = {
  __typename?: 'ResponseRoles';
  data?: Maybe<Array<Maybe<Roles>>>;
  errors?: Maybe<Array<Maybe<Errors>>>;
  message?: Maybe<Scalars['String']['output']>;
  pagination?: Maybe<Pagination>;
  success?: Maybe<Scalars['Boolean']['output']>;
};

export type ResponseSalesStore = {
  __typename?: 'ResponseSalesStore';
  data?: Maybe<StoreOrders>;
  errors?: Maybe<Array<Maybe<Errors>>>;
  message?: Maybe<Scalars['String']['output']>;
  success?: Maybe<Scalars['Boolean']['output']>;
};

export type ResponseScheduleStore = {
  __typename?: 'ResponseScheduleStore';
  data?: Maybe<StoreSchedule>;
  errors?: Maybe<Array<Maybe<Errors>>>;
  message?: Maybe<Scalars['String']['output']>;
  success?: Maybe<Scalars['Boolean']['output']>;
};

export type ResponseShoppingCart = {
  __typename?: 'ResponseShoppingCart';
  data?: Maybe<ShoppingCart>;
  errors?: Maybe<Array<Maybe<Errors>>>;
  message?: Maybe<Scalars['String']['output']>;
  success?: Maybe<Scalars['Boolean']['output']>;
};

export type ResponseUploadLogo = {
  __typename?: 'ResponseUploadLogo';
  data?: Maybe<Scalars['String']['output']>;
  errors?: Maybe<Array<Maybe<Errors>>>;
  message?: Maybe<Scalars['String']['output']>;
  success?: Maybe<Scalars['Boolean']['output']>;
};

export type ReverseCashMovementInput = {
  idempotencyKey: Scalars['String']['input'];
  movementId: Scalars['ID']['input'];
  reason: Scalars['String']['input'];
  sessionId: Scalars['ID']['input'];
};

export type RewardsAchievement = {
  __typename?: 'RewardsAchievement';
  /** Earned medal whose facts still hold; false = kept as history after a refund; null when not earned. */
  backed?: Maybe<Scalars['Boolean']['output']>;
  category: Scalars['String']['output'];
  code: Scalars['String']['output'];
  color: Scalars['String']['output'];
  confirmation?: Maybe<Scalars['String']['output']>;
  description: Scalars['String']['output'];
  draftReason?: Maybe<Scalars['String']['output']>;
  earnedAt?: Maybe<Scalars['String']['output']>;
  frequency: Scalars['String']['output'];
  icon: Scalars['String']['output'];
  metric?: Maybe<Scalars['String']['output']>;
  name: Scalars['String']['output'];
  progress?: Maybe<Scalars['String']['output']>;
  rarity: Scalars['String']['output'];
  /** Feature that must be usable before this medal can be worked on (e.g. whatsapp.access). */
  requiresFeature?: Maybe<Scalars['String']['output']>;
  shape: Scalars['String']['output'];
  state: RewardsAchievementState;
  target?: Maybe<Scalars['String']['output']>;
  unit?: Maybe<Scalars['String']['output']>;
  unlocks: Array<Scalars['String']['output']>;
  validation: Scalars['String']['output'];
  xp: Scalars['Int']['output'];
};

export enum RewardsAchievementState {
  Available = 'AVAILABLE',
  Draft = 'DRAFT',
  Earned = 'EARNED',
  Expired = 'EXPIRED',
  InProgress = 'IN_PROGRESS',
  Locked = 'LOCKED',
  PendingValidation = 'PENDING_VALIDATION',
  Revoked = 'REVOKED'
}

export type RewardsBudget = {
  __typename?: 'RewardsBudget';
  capCoins: Scalars['Int']['output'];
  closedAt?: Maybe<Scalars['String']['output']>;
  createdAt: Scalars['String']['output'];
  createdBy: Scalars['ID']['output'];
  id: Scalars['ID']['output'];
  name: Scalars['String']['output'];
  period: RewardsBudgetPeriod;
  periodKey: Scalars['String']['output'];
  reservedCoins: Scalars['Int']['output'];
  status: Scalars['String']['output'];
  usedCoins: Scalars['Int']['output'];
};

export enum RewardsBudgetPeriod {
  Monthly = 'MONTHLY',
  Total = 'TOTAL'
}

export type RewardsCampaign = {
  __typename?: 'RewardsCampaign';
  activatedAt?: Maybe<Scalars['String']['output']>;
  activatedBy?: Maybe<Scalars['ID']['output']>;
  budgetId: Scalars['ID']['output'];
  coins: Scalars['Int']['output'];
  createdAt: Scalars['String']['output'];
  createdBy: Scalars['ID']['output'];
  endedAt?: Maybe<Scalars['String']['output']>;
  endsAt?: Maybe<Scalars['String']['output']>;
  id: Scalars['ID']['output'];
  name: Scalars['String']['output'];
  startsAt: Scalars['String']['output'];
  status: RewardsCampaignStatus;
  triggerKind: RewardsCampaignTrigger;
  triggerRef: Scalars['String']['output'];
};

export type RewardsCampaignGrant = {
  __typename?: 'RewardsCampaignGrant';
  campaignId: Scalars['ID']['output'];
  coins: Scalars['Int']['output'];
  createdAt: Scalars['String']['output'];
  factKey: Scalars['String']['output'];
  outstandingCoins: Scalars['Int']['output'];
  reason?: Maybe<Scalars['String']['output']>;
  reversedAt?: Maybe<Scalars['String']['output']>;
  reversedCoins: Scalars['Int']['output'];
  status: Scalars['String']['output'];
};

export type RewardsCampaignInput = {
  budgetId: Scalars['ID']['input'];
  coins: Scalars['Int']['input'];
  endsAt?: InputMaybe<Scalars['String']['input']>;
  name: Scalars['String']['input'];
  startsAt: Scalars['String']['input'];
  triggerKind: RewardsCampaignTrigger;
  triggerRef: Scalars['String']['input'];
};

export type RewardsCampaignOperations = {
  __typename?: 'RewardsCampaignOperations';
  budgets: Array<RewardsBudget>;
  campaigns: Array<RewardsCampaign>;
  deliveries: Array<RewardsDelivery>;
  deliveryProvider?: Maybe<Scalars['String']['output']>;
  grants: Array<RewardsCampaignGrant>;
};

export enum RewardsCampaignStatus {
  Active = 'ACTIVE',
  Draft = 'DRAFT',
  Ended = 'ENDED',
  Paused = 'PAUSED'
}

export enum RewardsCampaignTrigger {
  AchievementEarned = 'ACHIEVEMENT_EARNED',
  ChallengeMatched = 'CHALLENGE_MATCHED',
  LevelReached = 'LEVEL_REACHED'
}

export type RewardsCatalogItem = {
  __typename?: 'RewardsCatalogItem';
  active: Scalars['Boolean']['output'];
  cost: Scalars['Int']['output'];
  fulfillment: RewardsFulfillment;
  id: Scalars['ID']['output'];
  name: Scalars['String']['output'];
  providerSku?: Maybe<Scalars['String']['output']>;
};

/** Tenant-scoped configuration; this is not a global campaign. */
export type RewardsChallenge = {
  __typename?: 'RewardsChallenge';
  draftRule: Scalars['String']['output'];
  draftXp: Scalars['Int']['output'];
  id: Scalars['ID']['output'];
  name: Scalars['String']['output'];
  publishedVersion: Scalars['Int']['output'];
  revision: Scalars['Int']['output'];
};

export type RewardsChallengeProgress = {
  __typename?: 'RewardsChallengeProgress';
  challengeId: Scalars['ID']['output'];
  challengeVersion: Scalars['Int']['output'];
  evaluatedAt: Scalars['String']['output'];
  explanation: Scalars['String']['output'];
  matched: Scalars['Boolean']['output'];
  periodStart: Scalars['String']['output'];
  xp: Scalars['Int']['output'];
};

export type RewardsChallengeVersion = {
  __typename?: 'RewardsChallengeVersion';
  challengeId: Scalars['ID']['output'];
  id: Scalars['ID']['output'];
  name: Scalars['String']['output'];
  publishedAt: Scalars['String']['output'];
  publishedBy: Scalars['String']['output'];
  rule: Scalars['String']['output'];
  version: Scalars['Int']['output'];
  xp: Scalars['Int']['output'];
};

export type RewardsCoinEntry = {
  __typename?: 'RewardsCoinEntry';
  actorId: Scalars['ID']['output'];
  createdAt: Scalars['String']['output'];
  delta: Scalars['Int']['output'];
  id: Scalars['ID']['output'];
  reason?: Maybe<Scalars['String']['output']>;
  sourceId: Scalars['String']['output'];
  type: Scalars['String']['output'];
};

export type RewardsCoinGrant = {
  __typename?: 'RewardsCoinGrant';
  amount: Scalars['Int']['output'];
  approvedAt?: Maybe<Scalars['String']['output']>;
  approvedBy?: Maybe<Scalars['ID']['output']>;
  reason: Scalars['String']['output'];
  requestedAt: Scalars['String']['output'];
  requestedBy: Scalars['ID']['output'];
  sourceId: Scalars['String']['output'];
};

export type RewardsDelivery = {
  __typename?: 'RewardsDelivery';
  attempts: Scalars['Int']['output'];
  createdAt: Scalars['String']['output'];
  deliveredAt?: Maybe<Scalars['String']['output']>;
  lastError?: Maybe<Scalars['String']['output']>;
  nextAttemptAt: Scalars['String']['output'];
  provider: Scalars['String']['output'];
  providerReference?: Maybe<Scalars['String']['output']>;
  reconciledAt?: Maybe<Scalars['String']['output']>;
  redemptionId: Scalars['ID']['output'];
  sku: Scalars['String']['output'];
  status: Scalars['String']['output'];
};

export type RewardsFeature = {
  __typename?: 'RewardsFeature';
  actionHref: Scalars['String']['output'];
  actionLabel: Scalars['String']['output'];
  confirmation?: Maybe<Scalars['String']['output']>;
  description: Scalars['String']['output'];
  duration: Scalars['String']['output'];
  graceEndsAt?: Maybe<Scalars['String']['output']>;
  grantedAt?: Maybe<Scalars['String']['output']>;
  icon: Scalars['String']['output'];
  key: Scalars['String']['output'];
  lockedDescription: Scalars['String']['output'];
  lockedTitle: Scalars['String']['output'];
  name: Scalars['String']['output'];
  revocation: Scalars['String']['output'];
  source?: Maybe<Scalars['String']['output']>;
  state: RewardsFeatureState;
  unlockedBy: Scalars['String']['output'];
  unlockedByName: Scalars['String']['output'];
  /** When the benefit consolidated (no longer affected by refunds). */
  vestedAt?: Maybe<Scalars['String']['output']>;
};

export type RewardsFeatureAccessState = {
  __typename?: 'RewardsFeatureAccessState';
  features: Array<RewardsFeature>;
  notifications: Array<RewardsNotification>;
  storeId: Scalars['ID']['output'];
};

export enum RewardsFeatureState {
  Expired = 'EXPIRED',
  /** Its backing was lost (e.g. a full refund); still usable until graceEndsAt. */
  GracePeriod = 'GRACE_PERIOD',
  Locked = 'LOCKED',
  NotGated = 'NOT_GATED',
  /** Unlocked and usable; consolidates with sustained sales. */
  Provisional = 'PROVISIONAL',
  /** Expansion operations paused until the next effective sale; data and team are kept. */
  Restricted = 'RESTRICTED',
  Revoked = 'REVOKED',
  Unlocked = 'UNLOCKED'
}

export enum RewardsFulfillment {
  External = 'EXTERNAL',
  Manual = 'MANUAL'
}

export type RewardsLevel = {
  __typename?: 'RewardsLevel';
  color: Scalars['String']['output'];
  icon: RewardsLevelIcon;
  minXp: Scalars['String']['output'];
  name: Scalars['String']['output'];
};

export enum RewardsLevelIcon {
  Badge = 'badge',
  Goal = 'goal',
  Promo = 'promo',
  Star = 'star'
}

export type RewardsLevelInput = {
  color: Scalars['String']['input'];
  icon: RewardsLevelIcon;
  minXp: Scalars['String']['input'];
  name: Scalars['String']['input'];
};

export enum RewardsLevelState {
  Current = 'CURRENT',
  Locked = 'LOCKED',
  Reached = 'REACHED'
}

export type RewardsLevelTransition = {
  __typename?: 'RewardsLevelTransition';
  direction: Scalars['String']['output'];
  fromLevel?: Maybe<Scalars['String']['output']>;
  fromXp: Scalars['String']['output'];
  occurredAt: Scalars['String']['output'];
  programVersion: Scalars['Int']['output'];
  reason: Scalars['String']['output'];
  seq: Scalars['Int']['output'];
  toLevel: Scalars['String']['output'];
  toXp: Scalars['String']['output'];
};

export type RewardsMerchantLevel = {
  __typename?: 'RewardsMerchantLevel';
  current?: Maybe<RewardsLevel>;
  levels: Array<RewardsLevel>;
  next?: Maybe<RewardsLevel>;
  publishedAt?: Maybe<Scalars['String']['output']>;
  remainingXp?: Maybe<Scalars['String']['output']>;
  version: Scalars['Int']['output'];
  xp: Scalars['String']['output'];
};

export type RewardsMetricOption = {
  __typename?: 'RewardsMetricOption';
  key: Scalars['String']['output'];
  label: Scalars['String']['output'];
  unit: Scalars['String']['output'];
};

export type RewardsNotification = {
  __typename?: 'RewardsNotification';
  createdAt: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  kind: Scalars['String']['output'];
  payload: Scalars['String']['output'];
};

export type RewardsProfile = {
  __typename?: 'RewardsProfile';
  achievements: Array<RewardsAchievement>;
  confirmedAt?: Maybe<Scalars['String']['output']>;
  /** Level projected by the central authority from synchronized facts (null when not linked or not yet confirmed). */
  confirmedLevel?: Maybe<RewardsProgramLevel>;
  confirmedXp?: Maybe<Scalars['String']['output']>;
  features: Array<RewardsFeature>;
  highest: RewardsProgramLevel;
  /** All XP ever earned (medals are history; never reduced by refunds). */
  historicalXp: Scalars['String']['output'];
  history: Array<RewardsLevelTransition>;
  level: RewardsProgramLevel;
  levels: Array<RewardsProgramLevel>;
  metricsAt?: Maybe<Scalars['String']['output']>;
  missingRequirements: Array<Scalars['String']['output']>;
  next?: Maybe<RewardsProgramLevel>;
  notifications: Array<RewardsNotification>;
  /** XP of medals whose facts no longer hold (e.g. refunded); counts again with the next effective sale. */
  pausedXp: Scalars['String']['output'];
  programName: Scalars['String']['output'];
  programVersion: Scalars['Int']['output'];
  progressBasisPoints: Scalars['Int']['output'];
  remainingXp?: Maybe<Scalars['String']['output']>;
  storeId: Scalars['ID']['output'];
  streak: Scalars['Int']['output'];
  sync: RewardsSyncState;
  /** XP that supports the current level (medals without current backing excluded). */
  xp: Scalars['String']['output'];
};

export type RewardsProgramDraft = {
  __typename?: 'RewardsProgramDraft';
  definitionJson: Scalars['String']['output'];
  metricCatalog: Array<RewardsMetricOption>;
  metrics: Array<Scalars['String']['output']>;
  publishedAt: Scalars['String']['output'];
  source: Scalars['String']['output'];
  version: Scalars['Int']['output'];
};

export type RewardsProgramLevel = {
  __typename?: 'RewardsProgramLevel';
  code: Scalars['String']['output'];
  color: Scalars['String']['output'];
  description: Scalars['String']['output'];
  icon: Scalars['String']['output'];
  minXp: Scalars['String']['output'];
  name: Scalars['String']['output'];
  rarity: Scalars['String']['output'];
  requires: Array<Scalars['String']['output']>;
  requiresNames: Array<Scalars['String']['output']>;
  state: RewardsLevelState;
  unlocks: Array<Scalars['String']['output']>;
};

export type RewardsProgramPreview = {
  __typename?: 'RewardsProgramPreview';
  currentLevel: Scalars['String']['output'];
  newAchievements: Array<Scalars['String']['output']>;
  projectedLevel: Scalars['String']['output'];
  removedAchievements: Array<Scalars['String']['output']>;
  xp: Scalars['String']['output'];
};

export type RewardsRedemption = {
  __typename?: 'RewardsRedemption';
  actorId: Scalars['ID']['output'];
  cost: Scalars['Int']['output'];
  createdAt: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  resolutionReference?: Maybe<Scalars['String']['output']>;
  resolvedAt?: Maybe<Scalars['String']['output']>;
  resolvedBy?: Maybe<Scalars['ID']['output']>;
  rewardId: Scalars['ID']['output'];
  rewardName: Scalars['String']['output'];
  status: RewardsRedemptionStatus;
};

export enum RewardsRedemptionOutcome {
  Cancelled = 'CANCELLED',
  Fulfilled = 'FULFILLED'
}

export enum RewardsRedemptionStatus {
  Cancelled = 'CANCELLED',
  Fulfilled = 'FULFILLED',
  Pending = 'PENDING'
}

/** Read-only simulation for an already closed calendar month in Bogotá. No rewards are granted. */
export type RewardsRuleSimulation = {
  __typename?: 'RewardsRuleSimulation';
  explanation: Scalars['String']['output'];
  matched?: Maybe<Scalars['Boolean']['output']>;
};

/** The token is returned only once; the authority stores its SHA-256 hash. */
export type RewardsSyncCredential = {
  __typename?: 'RewardsSyncCredential';
  installationId: Scalars['ID']['output'];
  token: Scalars['String']['output'];
};

export type RewardsSyncInstallation = {
  __typename?: 'RewardsSyncInstallation';
  coverageFrom?: Maybe<Scalars['String']['output']>;
  createdAt: Scalars['String']['output'];
  createdBy: Scalars['String']['output'];
  installationId: Scalars['ID']['output'];
  label: Scalars['String']['output'];
  lastSeenAt?: Maybe<Scalars['String']['output']>;
  revokedAt?: Maybe<Scalars['String']['output']>;
  status: RewardsSyncInstallationStatus;
  watermark?: Maybe<Scalars['String']['output']>;
};

export enum RewardsSyncInstallationStatus {
  Active = 'ACTIVE',
  Revoked = 'REVOKED'
}

export type RewardsSyncState = {
  __typename?: 'RewardsSyncState';
  capturedThrough?: Maybe<Scalars['String']['output']>;
  pending: Scalars['Int']['output'];
  quarantined: Scalars['Int']['output'];
  status: RewardsSyncStatus;
};

export enum RewardsSyncStatus {
  Central = 'CENTRAL',
  Error = 'ERROR',
  NotLinked = 'NOT_LINKED',
  Pending = 'PENDING',
  Synced = 'SYNCED'
}

export type RewardsWalletAccess = {
  __typename?: 'RewardsWalletAccess';
  actorId: Scalars['ID']['output'];
  available: Scalars['Boolean']['output'];
  canOperate: Scalars['Boolean']['output'];
  canRedeem: Scalars['Boolean']['output'];
  /** Platform operator of the active store: may author XP challenges. Does not need the central authority. */
  isPlatformOperator: Scalars['Boolean']['output'];
};

export type RewardsXpEntry = {
  __typename?: 'RewardsXpEntry';
  actorId: Scalars['ID']['output'];
  challengeId: Scalars['ID']['output'];
  challengeVersion: Scalars['Int']['output'];
  createdAt: Scalars['String']['output'];
  delta: Scalars['Int']['output'];
  id: Scalars['ID']['output'];
  periodStart: Scalars['String']['output'];
  revision: Scalars['Int']['output'];
};

export type Road = {
  __typename?: 'Road';
  rDatCre?: Maybe<Scalars['DateTime']['output']>;
  rDatMod?: Maybe<Scalars['DateTime']['output']>;
  rId: Scalars['ID']['output'];
  rName: Scalars['String']['output'];
  rState?: Maybe<Scalars['Int']['output']>;
};

/** Represents a role associated with a store. */
export type Roles = {
  __typename?: 'Roles';
  createdAt?: Maybe<Scalars['DateTime']['output']>;
  description?: Maybe<Scalars['String']['output']>;
  idRole: Scalars['ID']['output'];
  idStore: Scalars['ID']['output'];
  name: Scalars['String']['output'];
  permissions: Scalars['JSON']['output'];
  priority?: Maybe<Scalars['Int']['output']>;
  state: Scalars['Int']['output'];
  updatedAt?: Maybe<Scalars['DateTime']['output']>;
};

/** Employee assigned to the settled table account. */
export type SaleAttendant = {
  __typename?: 'SaleAttendant';
  /** Present only when the reader may open the employee profile (employees.read) and it is still active. */
  employeeId?: Maybe<Scalars['ID']['output']>;
  name?: Maybe<Scalars['String']['output']>;
  role?: Maybe<SalePaymentActorRole>;
};

export type SaleCalculatedExact = {
  __typename?: 'SaleCalculatedExact';
  courtesyAmount?: Maybe<Scalars['String']['output']>;
  delivery: Scalars['String']['output'];
  discountAmount: Scalars['String']['output'];
  discountableSubtotal: Scalars['String']['output'];
  extraGross: Scalars['String']['output'];
  extraNet: Scalars['String']['output'];
  globalDiscountValue: Scalars['String']['output'];
  grandTotal: Scalars['String']['output'];
  netTotal: Scalars['String']['output'];
  nominalGross?: Maybe<Scalars['String']['output']>;
  payableTotal: Scalars['String']['output'];
  productGross: Scalars['String']['output'];
  productNet: Scalars['String']['output'];
  subtotal: Scalars['String']['output'];
  tip: Scalars['String']['output'];
  totalDiscounts: Scalars['String']['output'];
  /** Impuesto sumado encima del precio (con snapshot fiscal = taxAdded). No incluye el impuesto incluido. */
  totalVat: Scalars['String']['output'];
};

export type SaleCalculatedExtra = {
  __typename?: 'SaleCalculatedExtra';
  discountAmount: Scalars['Float']['output'];
  gross: Scalars['Float']['output'];
  id: Scalars['ID']['output'];
  net: Scalars['Float']['output'];
  quantity: Scalars['Float']['output'];
  tax?: Maybe<SaleLineTax>;
};

export type SaleCalculatedLine = {
  __typename?: 'SaleCalculatedLine';
  commercialDiscountAmount: Scalars['Float']['output'];
  courtesyAmount?: Maybe<Scalars['Float']['output']>;
  discountAmount: Scalars['Float']['output'];
  discountableSubtotal: Scalars['Float']['output'];
  extras: Array<SaleCalculatedExtra>;
  extrasNet: Scalars['Float']['output'];
  extrasTotal: Scalars['Float']['output'];
  free: Scalars['Boolean']['output'];
  globalDiscountAmount: Scalars['Float']['output'];
  id: Scalars['ID']['output'];
  lineSubtotal: Scalars['Float']['output'];
  netTotal: Scalars['Float']['output'];
  originalProductTotal?: Maybe<Scalars['Float']['output']>;
  productGross: Scalars['Float']['output'];
  productNet: Scalars['Float']['output'];
  quantity: Scalars['Float']['output'];
  tax?: Maybe<SaleLineTax>;
  unitPrice: Scalars['Float']['output'];
  vatAmount: Scalars['Float']['output'];
};

export type SaleCalculatedTotals = {
  __typename?: 'SaleCalculatedTotals';
  courtesyAmount?: Maybe<Scalars['Float']['output']>;
  delivery: Scalars['Float']['output'];
  discountAmount: Scalars['Float']['output'];
  discountableSubtotal: Scalars['Float']['output'];
  exact: SaleCalculatedExact;
  extraNet: Scalars['Float']['output'];
  globalDiscountPercent: Scalars['Float']['output'];
  globalDiscountRequestedValue: Scalars['Float']['output'];
  globalDiscountType: Scalars['String']['output'];
  globalDiscountValue: Scalars['Float']['output'];
  grandTotal: Scalars['Float']['output'];
  grandTotalAfterGlobalDiscount: Scalars['Float']['output'];
  lines: Array<SaleCalculatedLine>;
  netTotal: Scalars['Float']['output'];
  nominalGross?: Maybe<Scalars['Float']['output']>;
  payableTotal: Scalars['Float']['output'];
  productGross: Scalars['Float']['output'];
  productNet: Scalars['Float']['output'];
  protectedExtras: Scalars['Float']['output'];
  subtotal: Scalars['Float']['output'];
  taxAdded?: Maybe<Scalars['Float']['output']>;
  taxBase?: Maybe<Scalars['Float']['output']>;
  taxBorneByMerchant?: Maybe<Scalars['Float']['output']>;
  taxIncluded?: Maybe<Scalars['Float']['output']>;
  taxTotal?: Maybe<Scalars['Float']['output']>;
  tip: Scalars['Float']['output'];
  totalDiscounts: Scalars['Float']['output'];
  totalExtras: Scalars['Float']['output'];
  /** Impuesto sumado encima del precio (con snapshot fiscal = taxAdded). No incluye el impuesto incluido. */
  totalVat: Scalars['Float']['output'];
  totals: Array<OrderTotals>;
  warnings: Array<Scalars['String']['output']>;
};

export type SaleCancellationBlocker = {
  __typename?: 'SaleCancellationBlocker';
  amountMinor?: Maybe<Scalars['String']['output']>;
  code: SaleCancellationBlockerCode;
};

/** Diferencia financiera que impide automatizar la cancelación (propina y domicilio se conservan, no bloquean). */
export enum SaleCancellationBlockerCode {
  CancellationSettlementMismatch = 'CANCELLATION_SETTLEMENT_MISMATCH',
  CancellationUnexplainedCharge = 'CANCELLATION_UNEXPLAINED_CHARGE'
}

/** Importes en unidades mínimas. null = desconocido o no derivable; '0' = cero registrado. */
export type SaleCancellationCharges = {
  __typename?: 'SaleCancellationCharges';
  appliedMinor?: Maybe<Scalars['String']['output']>;
  confirmedCollections: Scalars['Int']['output'];
  deliveryMinor?: Maybe<Scalars['String']['output']>;
  /** Modalidad de domicilio de la venta; null sin snapshot. */
  deliveryMode?: Maybe<Scalars['String']['output']>;
  /** Domicilio que el cliente pagó directo al proveedor (fuera del cobro). */
  externalDeliveryMinor?: Maybe<Scalars['String']['output']>;
  merchandiseMinor?: Maybe<Scalars['String']['output']>;
  /** Medio del único cobro confirmado; null con 0 o varios cobros confirmados. */
  paymentKind?: Maybe<Scalars['String']['output']>;
  pendingCollections: Scalars['Int']['output'];
  /** settled - applied (negativo: redondeo absorbido por el comercio). */
  roundingMinor?: Maybe<Scalars['String']['output']>;
  /** Dinero efectivamente recibido (efectivo ya redondeado). */
  settledMinor?: Maybe<Scalars['String']['output']>;
  /** Parte del domicilio cobrado que pertenece a un proveedor. */
  thirdPartyDeliveryMinor?: Maybe<Scalars['String']['output']>;
  tipMinor?: Maybe<Scalars['String']['output']>;
  /** Cargo sin explicar (applied - mercancía - propina - domicilio). Distinto de 0 es una diferencia financiera. */
  unexplainedMinor?: Maybe<Scalars['String']['output']>;
};

export enum SaleCancellationDisposition {
  Damaged = 'DAMAGED',
  NoStock = 'NO_STOCK',
  Restock = 'RESTOCK'
}

export type SaleCancellationFollowUp = {
  __typename?: 'SaleCancellationFollowUp';
  fiscalStatus: Scalars['String']['output'];
  kind: Scalars['String']['output'];
  /** VERIFY_PROVIDER | ISSUE_CREDIT_NOTE | CONFIRM_EXTERNAL | RECOVER | MANUAL_REVIEW */
  nextAction: Scalars['String']['output'];
  operationId: Scalars['ID']['output'];
  phase: Scalars['String']['output'];
  providerVerified: Scalars['Boolean']['output'];
  refundId?: Maybe<Scalars['ID']['output']>;
  requestedAt: Scalars['String']['output'];
  saleReference: Scalars['String']['output'];
  updatedAt: Scalars['String']['output'];
};

export type SaleCancellationLineDispositionInput = {
  disposition: SaleCancellationDisposition;
  shoppingCartId: Scalars['ID']['input'];
};

export enum SaleCancellationRecoveryOutcome {
  /** No refund existed; the operation was discarded and the sale can be cancelled again. */
  Discarded = 'DISCARDED',
  /** The refund existed and was linked to the operation. */
  Linked = 'LINKED'
}

export type SaleCancellationRecoveryResult = {
  __typename?: 'SaleCancellationRecoveryResult';
  cancellation: SaleCancellationView;
  outcome: SaleCancellationRecoveryOutcome;
};

export enum SaleCancellationState {
  AlreadyRefunded = 'ALREADY_REFUNDED',
  ChargesRequireManualReconciliation = 'CHARGES_REQUIRE_MANUAL_RECONCILIATION',
  Eligible = 'ELIGIBLE',
  FinanciallyCancelled = 'FINANCIALLY_CANCELLED',
  NotConcluded = 'NOT_CONCLUDED',
  OrderRejected = 'ORDER_REJECTED',
  PendingExternal = 'PENDING_EXTERNAL',
  PendingOtherRefund = 'PENDING_OTHER_REFUND',
  PendingWithdrawn = 'PENDING_WITHDRAWN',
  ReconciliationRequired = 'RECONCILIATION_REQUIRED',
  UnsupportedPayment = 'UNSUPPORTED_PAYMENT'
}

export type SaleCancellationView = {
  __typename?: 'SaleCancellationView';
  /** Diferencias financieras concretas (con importe) cuando el estado es CHARGES_REQUIRE_MANUAL_RECONCILIATION. */
  blockers: Array<SaleCancellationBlocker>;
  canRequest: Scalars['Boolean']['output'];
  cancellationStatus: SaleCancellationState;
  cashVerified: Scalars['Boolean']['output'];
  /** Desglose histórico del cobro, aunque la venta no sea cancelable. Null solo si no se pudo leer la venta. */
  charges?: Maybe<SaleCancellationCharges>;
  commercialStatus: Scalars['String']['output'];
  confirmedRefundMinor?: Maybe<Scalars['String']['output']>;
  /** Impuesto de las devoluciones ya confirmadas, por tarifa. */
  confirmedTaxes?: Maybe<Array<SaleRefundTaxPortion>>;
  effectiveMerchandiseMinor?: Maybe<Scalars['String']['output']>;
  excludedChargesMinor?: Maybe<Scalars['String']['output']>;
  fiscalDocumentReference?: Maybe<Scalars['String']['output']>;
  fiscalIssuedAt?: Maybe<Scalars['String']['output']>;
  /** NOT_EVALUATED | NOT_REQUIRED | CREDIT_NOTE_PENDING | CREDIT_NOTE_ISSUED */
  fiscalStatus?: Maybe<Scalars['String']['output']>;
  historicalState: Scalars['Int']['output'];
  issues: Array<Scalars['String']['output']>;
  kardexVerified: Scalars['Boolean']['output'];
  latestCancellationRefund?: Maybe<SaleRefundView>;
  lines: Array<SaleRefundAccountingLine>;
  operationId?: Maybe<Scalars['ID']['output']>;
  operationPhase?: Maybe<Scalars['String']['output']>;
  originalCollectedMinor?: Maybe<Scalars['String']['output']>;
  originalMerchandiseMinor?: Maybe<Scalars['String']['output']>;
  paymentKind?: Maybe<Scalars['String']['output']>;
  pendingRefundMinor?: Maybe<Scalars['String']['output']>;
  providerAmountMinor?: Maybe<Scalars['String']['output']>;
  providerReference?: Maybe<Scalars['String']['output']>;
  providerSettledAt?: Maybe<Scalars['String']['output']>;
  providerVerified?: Maybe<Scalars['Boolean']['output']>;
  providerVerifiedAt?: Maybe<Scalars['String']['output']>;
  /** Impuesto contenido en lo que aún se puede devolver, por tarifa. */
  remainingTaxes?: Maybe<Array<SaleRefundTaxPortion>>;
  saleId: Scalars['ID']['output'];
  saleReference: Scalars['String']['output'];
  verified: Scalars['Boolean']['output'];
};

/** Redondeo de efectivo de una venta (montos en unidades menores). */
export type SaleCashRounding = {
  __typename?: 'SaleCashRounding';
  /** true si se cobró en efectivo menos que el total de la venta. */
  applied: Scalars['Boolean']['output'];
  /** Efectivo que entró a la caja. */
  collectedMinor: Scalars['String']['output'];
  /** Explicación para mostrar; null si no hubo redondeo. */
  message?: Maybe<Scalars['String']['output']>;
  /** collected - total: 0 o negativo. */
  roundingMinor: Scalars['String']['output'];
  /** Total de la venta (no cambia con el redondeo). */
  saleTotalMinor: Scalars['String']['output'];
};

export type SaleDelivery = DeliveryFinancialTerms & {
  __typename?: 'SaleDelivery';
  beneficiary: DeliveryParty;
  collector: DeliveryParty;
  createdAt: Scalars['DateTime']['output'];
  createdBy: Scalars['ID']['output'];
  currency: Scalars['String']['output'];
  customerFee: Scalars['String']['output'];
  customerFeeMinor: Scalars['String']['output'];
  deliveryStatus: DeliveryStatus;
  externalCharge: Scalars['String']['output'];
  externalChargeMinor: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  idStore: Scalars['ID']['output'];
  merchantCost?: Maybe<Scalars['String']['output']>;
  merchantCostMinor?: Maybe<Scalars['String']['output']>;
  merchantRevenue: Scalars['String']['output'];
  merchantRevenueMinor: Scalars['String']['output'];
  methodCode: Scalars['String']['output'];
  methodId: Scalars['ID']['output'];
  methodName: Scalars['String']['output'];
  methodRevision: Scalars['Int']['output'];
  mode: DeliveryMode;
  policyVersion: Scalars['Int']['output'];
  posCharge: Scalars['String']['output'];
  posChargeMinor: Scalars['String']['output'];
  providerCost?: Maybe<Scalars['String']['output']>;
  providerCostMinor?: Maybe<Scalars['String']['output']>;
  providerName?: Maybe<Scalars['String']['output']>;
  providerRef?: Maybe<Scalars['String']['output']>;
  providerType: DeliveryProvider;
  saleId: Scalars['ID']['output'];
  saleReference: Scalars['String']['output'];
  thirdPartyPayable: Scalars['String']['output'];
  thirdPartyPayableMinor: Scalars['String']['output'];
  updatedAt: Scalars['DateTime']['output'];
  updatedBy: Scalars['ID']['output'];
};

export type SaleFinancialExact = {
  __typename?: 'SaleFinancialExact';
  change?: Maybe<Scalars['String']['output']>;
  delivery: Scalars['String']['output'];
  discountAmount: Scalars['String']['output'];
  gross: Scalars['String']['output'];
  netTotal: Scalars['String']['output'];
  payableTotal: Scalars['String']['output'];
  tip: Scalars['String']['output'];
};

/** Reparto financiero de una venta calculado por exact-cart-totals. Los importes son decimales exactos como texto. */
export type SaleFinancialSettlement = {
  __typename?: 'SaleFinancialSettlement';
  checkoutTotal: Scalars['String']['output'];
  classification: Scalars['String']['output'];
  currency: Scalars['String']['output'];
  customerFee?: Maybe<Scalars['String']['output']>;
  customerTotal?: Maybe<Scalars['String']['output']>;
  deliveryRevenue?: Maybe<Scalars['String']['output']>;
  externalCharge?: Maybe<Scalars['String']['output']>;
  merchandiseNet: Scalars['String']['output'];
  merchantCost?: Maybe<Scalars['String']['output']>;
  merchantRevenue?: Maybe<Scalars['String']['output']>;
  mode?: Maybe<Scalars['String']['output']>;
  policyVersion?: Maybe<Scalars['Int']['output']>;
  posCharge: Scalars['String']['output'];
  thirdPartyPayable?: Maybe<Scalars['String']['output']>;
  tip: Scalars['String']['output'];
};

export type SaleFinancials = {
  __typename?: 'SaleFinancials';
  breakdownVerified: Scalars['Boolean']['output'];
  calculated?: Maybe<SaleCalculatedTotals>;
  change?: Maybe<Scalars['Float']['output']>;
  currency: Scalars['String']['output'];
  delivery: Scalars['Float']['output'];
  deliveryIssues?: Maybe<Array<Scalars['String']['output']>>;
  /** El domicilio quedó verificado contra el snapshot de la venta. */
  deliveryVerified?: Maybe<Scalars['Boolean']['output']>;
  discountAmount: Scalars['Float']['output'];
  exact: SaleFinancialExact;
  gross: Scalars['Float']['output'];
  issues: Array<Scalars['String']['output']>;
  netTotal: Scalars['Float']['output'];
  payableTotal: Scalars['Float']['output'];
  persisted: SalePersistedAmounts;
  /** Reparto del cobro de la venta (domicilio, propina, terceros). null si el desglose no se pudo reconstruir. */
  settlement?: Maybe<SaleFinancialSettlement>;
  source: Scalars['String']['output'];
  summary: Array<SaleSummaryRow>;
  tax?: Maybe<SaleTaxTotals>;
  tip: Scalars['Float']['output'];
  valid: Scalars['Boolean']['output'];
};

/** TAX-2.3: impuesto de una línea vendida (snapshot persistido o recalculado desde él, nunca del catálogo). */
export type SaleLineTax = {
  __typename?: 'SaleLineTax';
  amount: Scalars['Float']['output'];
  base: Scalars['Float']['output'];
  /** Código EFECTIVO resuelto al vender (IVA_19, INC_8…). */
  code: Scalars['String']['output'];
  /** true: el impuesto estaba incluido en el precio; false: se cobró encima. */
  included: Scalars['Boolean']['output'];
  /** PERCENT | PER_UNIT */
  kind: Scalars['String']['output'];
  rate: Scalars['Float']['output'];
};

export enum SalePaymentActorRole {
  Employee = 'EMPLOYEE',
  Superadmin = 'SUPERADMIN'
}

export type SalePaymentEvidence = {
  __typename?: 'SalePaymentEvidence';
  actorEmployeeId?: Maybe<Scalars['ID']['output']>;
  actorEmployeeName?: Maybe<Scalars['String']['output']>;
  actorId?: Maybe<Scalars['ID']['output']>;
  actorName?: Maybe<Scalars['String']['output']>;
  actorRole?: Maybe<SalePaymentActorRole>;
  amountAppliedMinor: Scalars['String']['output'];
  cashChangeMinor?: Maybe<Scalars['String']['output']>;
  cashTenderedMinor?: Maybe<Scalars['String']['output']>;
  confirmationSource: Scalars['String']['output'];
  confirmedAt: Scalars['String']['output'];
  direction: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  methodNameSnapshot: Scalars['String']['output'];
  payId: Scalars['ID']['output'];
  paymentKind: FinancialPaymentKind;
  registerId?: Maybe<Scalars['ID']['output']>;
  registerName?: Maybe<Scalars['String']['output']>;
  roundingDeltaMinor: Scalars['String']['output'];
  sessionId: Scalars['ID']['output'];
  sessionOpenedAt?: Maybe<Scalars['String']['output']>;
  settlementAmountMinor: Scalars['String']['output'];
  status: Scalars['String']['output'];
};

/**
 * cashRoundDown: el cajero aceptó cobrar en efectivo el múltiplo inferior de la
 * moneda mínima cuando el total no es representable. La venta no cambia; la
 * diferencia queda registrada como redondeo de efectivo (cuenta 5395).
 * authorizationReference: referencia de autorización del datáfono o de la transferencia;
 * opcional en todos los medios (vacía se guarda null).
 */
export type SalePaymentInput = {
  amountApplied: Scalars['String']['input'];
  authorizationReference?: InputMaybe<Scalars['String']['input']>;
  cashRoundDown?: InputMaybe<Scalars['Boolean']['input']>;
  cashTendered?: InputMaybe<Scalars['String']['input']>;
  confirmed: Scalars['Boolean']['input'];
  expectedChange?: InputMaybe<Scalars['String']['input']>;
  idempotencyKey: Scalars['String']['input'];
  methodId: Scalars['ID']['input'];
};

export type SalePersistedAmounts = {
  __typename?: 'SalePersistedAmounts';
  change?: Maybe<Scalars['String']['output']>;
  delivery?: Maybe<Scalars['String']['output']>;
  discountAmount?: Maybe<Scalars['String']['output']>;
  gross?: Maybe<Scalars['String']['output']>;
  netTotal?: Maybe<Scalars['String']['output']>;
  tip?: Maybe<Scalars['String']['output']>;
};

export type SaleRefundAccounting = {
  __typename?: 'SaleRefundAccounting';
  cancelledRefundCount: Scalars['Int']['output'];
  cancelledRefundMinor: Scalars['String']['output'];
  commercialStatus: Scalars['String']['output'];
  confirmedRefundCount: Scalars['Int']['output'];
  confirmedRefundMinor: Scalars['String']['output'];
  /** Base e impuesto de las devoluciones confirmadas, por tarifa. */
  confirmedTaxes: Array<SaleRefundTaxPortion>;
  effectiveMerchandiseMinor: Scalars['String']['output'];
  issues: Array<Scalars['String']['output']>;
  kardexAudits: Array<SaleRefundKardexAudit>;
  kardexVerified: Scalars['Boolean']['output'];
  lines: Array<SaleRefundAccountingLine>;
  originalGrossMinor?: Maybe<Scalars['String']['output']>;
  originalMerchandiseMinor: Scalars['String']['output'];
  pendingRefundCount: Scalars['Int']['output'];
  pendingRefundMinor: Scalars['String']['output'];
  saleId: Scalars['ID']['output'];
  saleReference: Scalars['String']['output'];
  stockIssues: Array<Scalars['String']['output']>;
  verified: Scalars['Boolean']['output'];
};

export type SaleRefundAccountingLine = {
  __typename?: 'SaleRefundAccountingLine';
  catalogProductId: Scalars['ID']['output'];
  currentStock?: Maybe<Scalars['Int']['output']>;
  expectedRestockedQuantity: Scalars['Int']['output'];
  extras: Array<SaleRefundStockExtra>;
  manageStock?: Maybe<Scalars['Boolean']['output']>;
  productName: Scalars['String']['output'];
  remainingQuantity: Scalars['Int']['output'];
  reservedQuantity: Scalars['Int']['output'];
  restockVerified: Scalars['Boolean']['output'];
  restockedQuantity: Scalars['Int']['output'];
  returnedQuantity: Scalars['Int']['output'];
  shoppingCartId: Scalars['ID']['output'];
  soldProductId: Scalars['ID']['output'];
  soldQuantity: Scalars['Int']['output'];
  wasRestocked: Scalars['Boolean']['output'];
};

/** Efectivo exacto que entregaría una devolución en efectivo (misma lógica que requestSaleRefund, sin escribir). */
export type SaleRefundCashQuote = {
  __typename?: 'SaleRefundCashQuote';
  /** Importe comercial de la mercancía devuelta. */
  amountMinor: Scalars['String']['output'];
  /** Efectivo físico a entregar al cliente. */
  cashMinor: Scalars['String']['output'];
  representable: Scalars['Boolean']['output'];
  /** cashMinor − amountMinor; distinto de 0 solo al revertir un cobro redondeado. */
  roundingMinor: Scalars['String']['output'];
  /** Base e impuesto de la mercancía devuelta, por tarifa. */
  taxes: Array<SaleRefundTaxPortion>;
};

export type SaleRefundCashQuoteInput = {
  cashSessionId: Scalars['ID']['input'];
  defaultDisposition?: InputMaybe<SaleRefundDisposition>;
  items?: InputMaybe<Array<SaleRefundLineInput>>;
  saleReference: Scalars['String']['input'];
  scope: SaleRefundScope;
};

export enum SaleRefundDisposition {
  Damaged = 'DAMAGED',
  NoStock = 'NO_STOCK',
  Restock = 'RESTOCK'
}

export type SaleRefundItemView = {
  __typename?: 'SaleRefundItemView';
  amountMinor: Scalars['String']['output'];
  disposition: SaleRefundDisposition;
  id: Scalars['ID']['output'];
  quantity: Scalars['Int']['output'];
  shoppingCartId: Scalars['ID']['output'];
  /** Impuesto revertido en unidades menores */
  taxAmountMinor?: Maybe<Scalars['String']['output']>;
  /** Base devuelta en unidades menores (amountMinor = taxBaseMinor + taxAmountMinor) */
  taxBaseMinor?: Maybe<Scalars['String']['output']>;
  /** N1: categoría fiscal de la línea al vender; null en ventas sin desglose fiscal */
  taxCode?: Maybe<Scalars['String']['output']>;
  taxRate?: Maybe<Scalars['String']['output']>;
};

export type SaleRefundKardexAmount = {
  __typename?: 'SaleRefundKardexAmount';
  delta: Scalars['Int']['output'];
  key: Scalars['String']['output'];
};

export type SaleRefundKardexAudit = {
  __typename?: 'SaleRefundKardexAudit';
  actual: Array<SaleRefundKardexAmount>;
  expected: Array<SaleRefundKardexAmount>;
  issues: Array<Scalars['String']['output']>;
  refundId: Scalars['ID']['output'];
  verified: Scalars['Boolean']['output'];
};

export enum SaleRefundLineBlockReason {
  NoRemaining = 'NO_REMAINING',
  PendingRefund = 'PENDING_REFUND'
}

export type SaleRefundLineInput = {
  disposition: SaleRefundDisposition;
  quantity: Scalars['Int']['input'];
  shoppingCartId: Scalars['ID']['input'];
};

export type SaleRefundPreview = {
  __typename?: 'SaleRefundPreview';
  lines: Array<SaleRefundPreviewLine>;
  merchandiseNetMinor: Scalars['String']['output'];
  paymentKind: FinancialPaymentKind;
  /** Devolución externa pendiente (PENDING_EXTERNAL) que bloquea toda nueva solicitud de la venta; null si no hay. Misma regla que REFUND_PENDING_EXISTS. */
  pendingRefundId?: Maybe<Scalars['ID']['output']>;
  refundableMerchandiseMinor: Scalars['String']['output'];
  /** Suma de lo que aún se puede devolver; no es la base original de la venta. */
  remainingRefundableMinor: Scalars['String']['output'];
  /** Impuesto contenido en lo que aún se puede devolver, por tarifa. */
  remainingTaxes: Array<SaleRefundTaxPortion>;
  saleId: Scalars['ID']['output'];
  saleReference: Scalars['String']['output'];
};

export type SaleRefundPreviewLine = {
  __typename?: 'SaleRefundPreviewLine';
  allocatedMinor: Scalars['String']['output'];
  alreadyReservedQuantity: Scalars['Int']['output'];
  /** Por qué la línea no admite más devolución; null si quedan unidades. */
  blockedReason?: Maybe<SaleRefundLineBlockReason>;
  /** Unidades en devoluciones externas pendientes (PENDING_EXTERNAL). */
  pendingQuantity: Scalars['Int']['output'];
  productName: Scalars['String']['output'];
  /** Importe que aún se puede devolver de las unidades restantes de la línea (0 si no quedan). */
  remainingMinor: Scalars['String']['output'];
  remainingQuantity: Scalars['Int']['output'];
  /** Por qué la línea no admite «A inventario» (el producto o un complemento no es reintegrable en este comercio); null si sí. No bloquea la devolución. */
  restockBlockedReason?: Maybe<SaleRefundRestockBlockReason>;
  /** Unidades ya devueltas (devoluciones COMPLETED). */
  returnedQuantity: Scalars['Int']['output'];
  shoppingCartId: Scalars['ID']['output'];
  soldQuantity: Scalars['Int']['output'];
};

/** Importe comercial y desglose fiscal de lo que devolvería una selección, en cualquier medio de pago (sin escribir). */
export type SaleRefundQuote = {
  __typename?: 'SaleRefundQuote';
  amountMinor: Scalars['String']['output'];
  taxes: Array<SaleRefundTaxPortion>;
};

export type SaleRefundQuoteInput = {
  defaultDisposition?: InputMaybe<SaleRefundDisposition>;
  items?: InputMaybe<Array<SaleRefundLineInput>>;
  saleReference: Scalars['String']['input'];
  scope: SaleRefundScope;
};

export enum SaleRefundRestockBlockReason {
  StockMissing = 'STOCK_MISSING',
  StockUnmanaged = 'STOCK_UNMANAGED'
}

export enum SaleRefundScope {
  FullRemaining = 'FULL_REMAINING',
  Selected = 'SELECTED'
}

export enum SaleRefundStatus {
  Cancelled = 'CANCELLED',
  Completed = 'COMPLETED',
  PendingExternal = 'PENDING_EXTERNAL'
}

export type SaleRefundStockExtra = {
  __typename?: 'SaleRefundStockExtra';
  catalogId: Scalars['ID']['output'];
  currentStock?: Maybe<Scalars['Int']['output']>;
  expectedRestockedQuantity: Scalars['Int']['output'];
  manageStock?: Maybe<Scalars['Boolean']['output']>;
  name: Scalars['String']['output'];
  restockVerified: Scalars['Boolean']['output'];
  restockedQuantity: Scalars['Int']['output'];
  soldQuantity: Scalars['Int']['output'];
  wasRestocked: Scalars['Boolean']['output'];
};

/** Base e impuesto de un importe devuelto, por código y tarifa. Vacío en ventas sin snapshot fiscal. */
export type SaleRefundTaxPortion = {
  __typename?: 'SaleRefundTaxPortion';
  baseMinor: Scalars['String']['output'];
  rate: Scalars['String']['output'];
  taxCode: Scalars['String']['output'];
  taxMinor: Scalars['String']['output'];
};

export type SaleRefundView = {
  __typename?: 'SaleRefundView';
  amountMinor: Scalars['String']['output'];
  cancelReason?: Maybe<Scalars['String']['output']>;
  cancelledAt?: Maybe<Scalars['String']['output']>;
  cancelledBy?: Maybe<Scalars['ID']['output']>;
  cashSessionId?: Maybe<Scalars['ID']['output']>;
  confirmedAt?: Maybe<Scalars['String']['output']>;
  confirmedBy?: Maybe<Scalars['ID']['output']>;
  /** Empleado de quien confirmó en este comercio; null si es el dueño o no tiene ficha. */
  confirmedByEmployeeId?: Maybe<Scalars['ID']['output']>;
  /** Nombre de quien confirmó el abono o entregó el efectivo. */
  confirmedByName?: Maybe<Scalars['String']['output']>;
  externalReference?: Maybe<Scalars['String']['output']>;
  id: Scalars['ID']['output'];
  items: Array<SaleRefundItemView>;
  originalPaymentId: Scalars['ID']['output'];
  paymentId?: Maybe<Scalars['ID']['output']>;
  reason: Scalars['String']['output'];
  requestedAt: Scalars['String']['output'];
  requestedBy: Scalars['ID']['output'];
  /** Empleado de quien solicitó en este comercio (para abrir su ficha); null si es el dueño o no tiene ficha. */
  requestedByEmployeeId?: Maybe<Scalars['ID']['output']>;
  /** Nombre de quien solicitó (solo el nombre; null si no está registrado). */
  requestedByName?: Maybe<Scalars['String']['output']>;
  saleId: Scalars['ID']['output'];
  saleReference: Scalars['String']['output'];
  scope: SaleRefundScope;
  status: SaleRefundStatus;
};

export type SaleSettlement = {
  __typename?: 'SaleSettlement';
  confirmedRefundMinor: Scalars['String']['output'];
  lastRefundAt?: Maybe<Scalars['String']['output']>;
  netMinor: Scalars['String']['output'];
  originalMinor: Scalars['String']['output'];
  pendingRefundMinor: Scalars['String']['output'];
  /** A refund is waiting for external confirmation. */
  refundPending: Scalars['Boolean']['output'];
  returnedUnits: Scalars['Int']['output'];
  state: SaleSettlementState;
};

/** Financial state of a sale, independent from the operational order state. */
export enum SaleSettlementState {
  Cancelled = 'CANCELLED',
  FullyRefunded = 'FULLY_REFUNDED',
  Paid = 'PAID',
  PartiallyRefunded = 'PARTIALLY_REFUNDED',
  Unpaid = 'UNPAID'
}

export type SaleSummaryRow = {
  __typename?: 'SaleSummaryRow';
  effect: SaleTotalEffect;
  exactValue: Scalars['String']['output'];
  key: Scalars['String']['output'];
  name: Scalars['String']['output'];
  unit: SaleTotalUnit;
  value: Scalars['Float']['output'];
};

/** Table of a sale as it was when the sale was registered (snapshot). */
export type SaleTable = {
  __typename?: 'SaleTable';
  section?: Maybe<Scalars['String']['output']>;
  tableId: Scalars['ID']['output'];
  tableName?: Maybe<Scalars['String']['output']>;
};

export type SaleTaxExact = {
  __typename?: 'SaleTaxExact';
  addedTotal: Scalars['String']['output'];
  includedTotal: Scalars['String']['output'];
};

/** TAX-2.3: desglose fiscal persistido por tarifa (tabla sale_tax_lines). */
export type SaleTaxLine = {
  __typename?: 'SaleTaxLine';
  base: Scalars['Float']['output'];
  lineCount: Scalars['Int']['output'];
  rate: Scalars['Float']['output'];
  tax: Scalars['Float']['output'];
  taxCode: Scalars['String']['output'];
  taxKind: Scalars['String']['output'];
};

/** TAX-2.3: totales fiscales persistidos de la venta (null en ventas sin taxEngineVersion). */
export type SaleTaxTotals = {
  __typename?: 'SaleTaxTotals';
  /** Impuesto excluido cobrado encima: ya forma parte de netTotal y payableTotal. */
  addedTotal: Scalars['Float']['output'];
  engineVersion: Scalars['Int']['output'];
  exact: SaleTaxExact;
  includedTotal: Scalars['Float']['output'];
};

export enum SaleTotalEffect {
  Add = 'ADD',
  Info = 'INFO',
  Subtract = 'SUBTRACT',
  Total = 'TOTAL'
}

export enum SaleTotalUnit {
  Money = 'MONEY',
  Percent = 'PERCENT'
}

export type SalesAmountTodayResponse = {
  __typename?: 'SalesAmountTodayResponse';
  message: Scalars['String']['output'];
  success: Scalars['Boolean']['output'];
  total: Scalars['Float']['output'];
};

export type SalesBoard = {
  __typename?: 'SalesBoard';
  counts: Array<SalesBoardCount>;
  pages: Array<SalesBoardPage>;
  unclassified: SalesBoardCount;
};

export type SalesBoardCount = {
  __typename?: 'SalesBoardCount';
  columnId: Scalars['ID']['output'];
  count: Scalars['Int']['output'];
  /** Sales of the column with a refund requested and not yet confirmed. */
  refundPending: Scalars['Int']['output'];
};

export type SalesBoardPage = {
  __typename?: 'SalesBoardPage';
  columnIds: Array<Scalars['ID']['output']>;
  data: Array<StoreOrders>;
  pagination: Pagination;
};

export type SalesBoardPageInput = {
  /** Board column ids (status ids, REFUNDED, __unclassified__); empty = every column in board order. */
  columnIds?: InputMaybe<Array<Scalars['ID']['input']>>;
  page?: InputMaybe<Scalars['Int']['input']>;
};

export enum SalesBoardSort {
  AmountAsc = 'AMOUNT_ASC',
  AmountDesc = 'AMOUNT_DESC',
  Manual = 'MANUAL',
  Newest = 'NEWEST',
  Oldest = 'OLDEST'
}

/**
 * Sales KPIs. *Minor fields are exact integers in centavos (as strings).
 * Period flows: gross, refunds, net, collected, refunded. Cohort (sales created in the period, at the cut-off): counts and average ticket.
 */
export type SalesIndicators = {
  __typename?: 'SalesIndicators';
  asOf: SalesIndicatorsAsOf;
  /** Net of effective sales of the cohort / effective sales count; 0 when there are none. */
  averageTicketMinor: Scalars['String']['output'];
  cancelledSalesCount: Scalars['Int']['output'];
  cutoff: Scalars['String']['output'];
  effectiveNetAmountMinor: Scalars['String']['output'];
  /** Concluded sales of the period that are not fully refunded at the cut-off. */
  effectiveSalesCount: Scalars['Int']['output'];
  endAt: Scalars['String']['output'];
  fullyRefundedSalesCount: Scalars['Int']['output'];
  /** Recognized merchandise of concluded sales created in the period. */
  grossSalesAmountMinor: Scalars['String']['output'];
  grossSalesCount: Scalars['Int']['output'];
  issues: Array<Scalars['String']['output']>;
  /** Gross minus refunds confirmed in the period (refunds of earlier sales included). May be negative. */
  netSalesAmountMinor: Scalars['String']['output'];
  partiallyRefundedSalesCount: Scalars['Int']['output'];
  pendingRefundAmountMinor: Scalars['String']['output'];
  refundAmountMinor: Scalars['String']['output'];
  refundCount: Scalars['Int']['output'];
  startAt: Scalars['String']['output'];
  timezone: Scalars['String']['output'];
  /** Money collected (sale_payments COLLECTION) in the period. */
  totalCollectedMinor: Scalars['String']['output'];
  /** Money paid back (sale_payments REFUND) in the period. */
  totalRefundedMinor: Scalars['String']['output'];
};

/**
 * PERIOD_CLOSE: sales of the period as they stood when it ended (closed periods do not change).
 * NOW: the same sales with every refund confirmed up to now.
 */
export enum SalesIndicatorsAsOf {
  Now = 'NOW',
  PeriodClose = 'PERIOD_CLOSE'
}

export type SalesReconciliationReport = {
  __typename?: 'SalesReconciliationReport';
  byDay: Array<ReconciliationGroup>;
  byDelivery: Array<ReconciliationGroup>;
  byPayment: Array<ReconciliationGroup>;
  channel: Scalars['Int']['output'];
  currency: Scalars['String']['output'];
  from: Scalars['String']['output'];
  generatedAt: Scalars['String']['output'];
  rows: Array<ReconciliationRow>;
  scope: Scalars['String']['output'];
  summary: ReconciliationSummary;
  timezone: Scalars['String']['output'];
  to: Scalars['String']['output'];
};

export type SaveOrderWorkflowInput = {
  enabled: Scalars['Boolean']['input'];
  /** Version you edited; a concurrent save makes this fail instead of overwriting it. */
  expectedVersion: Scalars['Int']['input'];
  lockedStatusIds: Array<Scalars['ID']['input']>;
  transitions: Array<OrderWorkflowTransitionInput>;
};

export type SaveOrderWorkflowPayload = {
  __typename?: 'SaveOrderWorkflowPayload';
  code?: Maybe<Scalars['String']['output']>;
  message: Scalars['String']['output'];
  success: Scalars['Boolean']['output'];
  workflow?: Maybe<OrderWorkflow>;
};

export type SendSaleReceiptWhatsappResult = {
  __typename?: 'SendSaleReceiptWhatsappResult';
  message: Scalars['String']['output'];
  phone?: Maybe<Scalars['String']['output']>;
  /** SENT | INVALID_PHONE | SALE_NOT_FOUND | SENDER_NOT_AVAILABLE | RATE_LIMITED | FAILED */
  status: Scalars['String']['output'];
  success: Scalars['Boolean']['output'];
};

export type SetImageCategoryProductInput = {
  carProId: Scalars['ID']['input'];
  image: Scalars['Upload']['input'];
};

export type SetImageExtraProductInput = {
  exPid: Scalars['ID']['input'];
  image: Scalars['Upload']['input'];
};

export type ShoppingCart = {
  __typename?: 'ShoppingCart';
  cantProducts?: Maybe<Scalars['Int']['output']>;
  comments?: Maybe<Scalars['String']['output']>;
  createdAt?: Maybe<Scalars['DateTime']['output']>;
  getStore?: Maybe<Store>;
  id?: Maybe<Scalars['ID']['output']>;
  idStore?: Maybe<Scalars['ID']['output']>;
  idUser?: Maybe<Scalars['ID']['output']>;
  pId?: Maybe<Scalars['ID']['output']>;
  priceProduct?: Maybe<Scalars['Float']['output']>;
  products?: Maybe<ProductFood>;
  refCodePid?: Maybe<Scalars['String']['output']>;
  sState?: Maybe<Scalars['Int']['output']>;
  shoppingCartId?: Maybe<Scalars['ID']['output']>;
  shoppingCartRefCode?: Maybe<Scalars['String']['output']>;
  /** TAX-2.3: impuesto persistido de la línea vendida (null si se vendió sin impuesto). */
  tax?: Maybe<SaleLineTax>;
  updatedAt?: Maybe<Scalars['DateTime']['output']>;
};

export type StockMovementSummary = {
  __typename?: 'StockMovementSummary';
  date?: Maybe<Scalars['String']['output']>;
  total_adjustment?: Maybe<Scalars['Int']['output']>;
  total_in?: Maybe<Scalars['Int']['output']>;
  total_out?: Maybe<Scalars['Int']['output']>;
};

/** Producto descuadrado: difference = stock − kardex (Σ delta). */
export type StockReconciliationRow = {
  __typename?: 'StockReconciliationRow';
  difference: Scalars['Int']['output'];
  kardex: Scalars['Int']['output'];
  manageStock: Scalars['Boolean']['output'];
  pId: Scalars['ID']['output'];
  pName?: Maybe<Scalars['String']['output']>;
  stock: Scalars['Int']['output'];
};

export type StockUpdatedByIdPayload = {
  __typename?: 'StockUpdatedByIdPayload';
  event: Scalars['String']['output'];
  meta?: Maybe<Scalars['JSON']['output']>;
  newStock: Scalars['Int']['output'];
  pId: Scalars['String']['output'];
  previousStock: Scalars['Int']['output'];
};

export type Store = {
  __typename?: 'Store';
  Image?: Maybe<Scalars['String']['output']>;
  ImageName?: Maybe<Scalars['String']['output']>;
  NitStore?: Maybe<Scalars['String']['output']>;
  ULocation?: Maybe<Scalars['String']['output']>;
  Viaprincipal?: Maybe<Scalars['String']['output']>;
  addressStore?: Maybe<Scalars['String']['output']>;
  banner?: Maybe<Scalars['String']['output']>;
  cId?: Maybe<Scalars['ID']['output']>;
  catStore?: Maybe<Scalars['ID']['output']>;
  cateStore?: Maybe<CatStore>;
  city?: Maybe<City>;
  createdAt?: Maybe<Scalars['DateTime']['output']>;
  ctId?: Maybe<Scalars['ID']['output']>;
  dId?: Maybe<Scalars['ID']['output']>;
  dailyGoal?: Maybe<Scalars['Float']['output']>;
  deliveryTimeMinutes?: Maybe<Scalars['Int']['output']>;
  department?: Maybe<Department>;
  description?: Maybe<Scalars['String']['output']>;
  documentIdentifier?: Maybe<Scalars['String']['output']>;
  emailStore?: Maybe<Scalars['String']['output']>;
  getStoreSchedules?: Maybe<Array<Maybe<StoreSchedule>>>;
  id?: Maybe<Scalars['ID']['output']>;
  idStore?: Maybe<Scalars['ID']['output']>;
  neighborhoodStore?: Maybe<Scalars['String']['output']>;
  open?: Maybe<Scalars['Int']['output']>;
  pais?: Maybe<Country>;
  scheduleOpenAll?: Maybe<Scalars['Boolean']['output']>;
  secVia?: Maybe<Scalars['String']['output']>;
  siteWeb?: Maybe<Scalars['String']['output']>;
  socialRaz?: Maybe<Scalars['String']['output']>;
  storeName?: Maybe<Scalars['String']['output']>;
  storeOwner?: Maybe<Scalars['String']['output']>;
  storePhone?: Maybe<Scalars['String']['output']>;
  typeContribute?: Maybe<Scalars['String']['output']>;
  typeRegiments?: Maybe<Scalars['String']['output']>;
  uPhoNum?: Maybe<Scalars['String']['output']>;
  uState?: Maybe<Scalars['String']['output']>;
  upLat?: Maybe<Scalars['String']['output']>;
  upLon?: Maybe<Scalars['String']['output']>;
};

export type StoreInfoInput = {
  addressStore?: InputMaybe<Scalars['String']['input']>;
  cId?: InputMaybe<Scalars['ID']['input']>;
  ctId?: InputMaybe<Scalars['ID']['input']>;
  dId?: InputMaybe<Scalars['ID']['input']>;
  deliveryTimeMinutes?: InputMaybe<Scalars['Int']['input']>;
  description?: InputMaybe<Scalars['String']['input']>;
  emailStore?: InputMaybe<Scalars['String']['input']>;
  neighborhoodStore?: InputMaybe<Scalars['String']['input']>;
  siteWeb?: InputMaybe<Scalars['String']['input']>;
  storeName?: InputMaybe<Scalars['String']['input']>;
  storePhone?: InputMaybe<Scalars['String']['input']>;
};

export type StoreLegalProfileUpdateResponse = {
  __typename?: 'StoreLegalProfileUpdateResponse';
  message: Scalars['String']['output'];
  success: Scalars['Boolean']['output'];
  /** H5: cambios programados pendientes que este cambio inmediato reemplazó (dejan de regir) */
  supersededCount: Scalars['Int']['output'];
  version?: Maybe<StoreTaxProfileVersion>;
};

/** Perfil fiscal de la tienda para su propietario */
export type StoreLegalProfileView = {
  __typename?: 'StoreLegalProfileView';
  businessName: Scalars['String']['output'];
  /** Versión del perfil fiscal que rige ahora; null si aún no hay versiones */
  currentVersionId?: Maybe<Scalars['ID']['output']>;
  documentType: Scalars['String']['output'];
  /** Productor de bienes exentos declarado; null = sin declarar */
  exemptProducer?: Maybe<Scalars['Boolean']['output']>;
  /** Responsable de INC declarado; null = sin declarar */
  incResponsible?: Maybe<Scalars['Boolean']['output']>;
  isFranchise: Scalars['Boolean']['output'];
  /** NATURAL | JURIDICA */
  personType: Scalars['String']['output'];
  /** Régimen vigente: RESPONSABLE_IVA | NO_RESPONSABLE_IVA | REGIMEN_SIMPLE */
  taxRegime: Scalars['String']['output'];
  tradeName?: Maybe<Scalars['String']['output']>;
  /** Responsable de IVA declarado; null = sin declarar (se deriva del régimen) */
  vatResponsible?: Maybe<Scalars['Boolean']['output']>;
  /** Versiones más recientes primero */
  versions: Array<StoreTaxProfileVersion>;
};

/** Operational board status; independent from the financial idStatus. */
export type StoreOrders = {
  __typename?: 'StoreOrders';
  /** Column where the board shows this order, decided by the backend (REFUNDED for fully refunded sales). */
  boardColumnId?: Maybe<Scalars['ID']['output']>;
  boardStatusId?: Maybe<Scalars['ID']['output']>;
  cancellationSummary?: Maybe<SaleCancellationView>;
  cashPaymentEvidence?: Maybe<Array<SalePaymentEvidence>>;
  /** Redondeo de efectivo del cobro. La venta no cambia: la diferencia va a la cuenta 5395. Null si no hubo cobro en efectivo. */
  cashRounding?: Maybe<SaleCashRounding>;
  change?: Maybe<Scalars['Float']['output']>;
  channel?: Maybe<Scalars['Int']['output']>;
  client?: Maybe<Clients>;
  createdAt?: Maybe<Scalars['DateTime']['output']>;
  date?: Maybe<Scalars['DateTime']['output']>;
  discountAmount?: Maybe<Scalars['Float']['output']>;
  discountType?: Maybe<Scalars['String']['output']>;
  discountValue?: Maybe<Scalars['Int']['output']>;
  financials?: Maybe<SaleFinancials>;
  getOneStore?: Maybe<Store>;
  getUser?: Maybe<User>;
  id?: Maybe<Scalars['ID']['output']>;
  idStore?: Maybe<Scalars['ID']['output']>;
  /** Units sold (sum of the sale's line quantities); 0 when the order has no lines. Null only when the order is not this store's. */
  itemsCount?: Maybe<Scalars['Int']['output']>;
  locationUser?: Maybe<Scalars['String']['output']>;
  /** Neto de mercancía. En ventas con taxEngineVersion incluye el impuesto excluido (taxAddedTotal). */
  netTotal?: Maybe<Scalars['Float']['output']>;
  pCodeRef?: Maybe<Scalars['String']['output']>;
  pDatCre?: Maybe<Scalars['DateTime']['output']>;
  pDatMod?: Maybe<Scalars['DateTime']['output']>;
  pSState?: Maybe<Scalars['ID']['output']>;
  payId?: Maybe<Scalars['ID']['output']>;
  paymentMethod?: Maybe<PaymentMethod>;
  pdpId?: Maybe<Scalars['ID']['output']>;
  ppState?: Maybe<Scalars['Int']['output']>;
  refundSummary?: Maybe<SaleRefundAccounting>;
  saleAttendant?: Maybe<SaleAttendant>;
  /** Financial state derived from refunds; the operational status keeps its own value. */
  settlement?: Maybe<SaleSettlement>;
  shoppingCartRefCode?: Maybe<Scalars['String']['output']>;
  shoppingCarts?: Maybe<Array<Maybe<ShoppingCart>>>;
  status?: Maybe<Scalars['String']['output']>;
  statusOrder?: Maybe<OrderStatusType>;
  store?: Maybe<Store>;
  table?: Maybe<SaleTable>;
  tableId?: Maybe<Scalars['ID']['output']>;
  /** Table session (open tab) this sale settled, if any. */
  tableSessionId?: Maybe<Scalars['ID']['output']>;
  /** Impuesto excluido cobrado encima (incluido en netTotal). */
  taxAddedTotal?: Maybe<Scalars['Float']['output']>;
  /** H5: impuesto contenido en el domicilio propio (ya está en el desglose por tarifa; no en taxIncludedTotal). */
  taxDeliveryTotal?: Maybe<Scalars['Float']['output']>;
  /** TAX-2.3: versión de la regla fiscal; null = venta sin snapshot fiscal (verificación antigua). */
  taxEngineVersion?: Maybe<Scalars['Int']['output']>;
  /** Impuesto contenido en los precios (no cambia el total). */
  taxIncludedTotal?: Maybe<Scalars['Float']['output']>;
  /** Desglose persistido por tarifa. Solo se resuelve en la consulta de una venta (getOneSalesStore); null en listados. */
  taxSummary?: Maybe<Array<SaleTaxLine>>;
  tip?: Maybe<Scalars['Float']['output']>;
  totalProductsPrice?: Maybe<Scalars['Float']['output']>;
  totals?: Maybe<Array<Maybe<OrderTotals>>>;
  unidProducts?: Maybe<Scalars['Int']['output']>;
  updatedAt?: Maybe<Scalars['DateTime']['output']>;
  valueDelivery?: Maybe<Scalars['Float']['output']>;
};

export type StoreSchedule = {
  __typename?: 'StoreSchedule';
  id?: Maybe<Scalars['ID']['output']>;
  idStore?: Maybe<Scalars['ID']['output']>;
  schDay?: Maybe<Scalars['Int']['output']>;
  schHoEnd?: Maybe<Scalars['String']['output']>;
  schHoSta?: Maybe<Scalars['String']['output']>;
  schId?: Maybe<Scalars['ID']['output']>;
  schState?: Maybe<Scalars['Int']['output']>;
  store?: Maybe<Store>;
};

export type StoreSetupDismissResponse = {
  __typename?: 'StoreSetupDismissResponse';
  message: Scalars['String']['output'];
  success: Scalars['Boolean']['output'];
};

export enum StoreSetupMissing {
  Address = 'address',
  Logo = 'logo',
  Phone = 'phone'
}

export type StoreSetupStatus = {
  __typename?: 'StoreSetupStatus';
  completed: Scalars['Int']['output'];
  dismissed: Scalars['Boolean']['output'];
  requiredComplete: Scalars['Boolean']['output'];
  steps: Array<StoreSetupStep>;
  total: Scalars['Int']['output'];
  /** Answer to «¿manejas recetas?»; null until answered. false hides /purchases/recipes. */
  usesRecipes?: Maybe<Scalars['Boolean']['output']>;
};

export type StoreSetupStep = {
  __typename?: 'StoreSetupStep';
  count: Scalars['Int']['output'];
  done: Scalars['Boolean']['output'];
  /** Done only thanks to the tenant seed (schedules: open 24 h every day). */
  isDefault: Scalars['Boolean']['output'];
  key: StoreSetupStepKey;
  /** What is still empty (storeProfile: logo, phone, address). */
  missing: Array<StoreSetupMissing>;
  required: Scalars['Boolean']['output'];
};

export enum StoreSetupStepKey {
  Categories = 'categories',
  Products = 'products',
  Schedules = 'schedules',
  StoreProfile = 'storeProfile',
  Tables = 'tables'
}

export type StoreTable = {
  __typename?: 'StoreTable';
  createdAt: Scalars['DateTime']['output'];
  seats?: Maybe<Scalars['Int']['output']>;
  section?: Maybe<Scalars['String']['output']>;
  tableId: Scalars['ID']['output'];
  tableName: Scalars['String']['output'];
  tableState?: Maybe<Scalars['Int']['output']>;
  updatedAt: Scalars['DateTime']['output'];
};

export type StoreTableDraftInput = {
  seats: Scalars['Int']['input'];
  section?: InputMaybe<Scalars['String']['input']>;
  tableName: Scalars['String']['input'];
};

export type StoreTablesResponse = {
  __typename?: 'StoreTablesResponse';
  code?: Maybe<Scalars['String']['output']>;
  data?: Maybe<Array<StoreTable>>;
  errors?: Maybe<Array<Maybe<Errors>>>;
  message: Scalars['String']['output'];
  success: Scalars['Boolean']['output'];
};

export type StoreTaxProfile = {
  __typename?: 'StoreTaxProfile';
  activity?: Maybe<Scalars['String']['output']>;
  activitySource?: Maybe<Scalars['String']['output']>;
  defaultTaxCode?: Maybe<Scalars['String']['output']>;
  deliveryTaxable: Scalars['Boolean']['output'];
  exemptProducer?: Maybe<Scalars['Boolean']['output']>;
  incResponsible?: Maybe<Scalars['Boolean']['output']>;
  pricesIncludeTax?: Maybe<Scalars['Boolean']['output']>;
  primaryActivityCode?: Maybe<Scalars['String']['output']>;
  primaryActivityName?: Maybe<Scalars['String']['output']>;
  regime?: Maybe<Scalars['String']['output']>;
  regimeSource?: Maybe<Scalars['String']['output']>;
  taxEnabled: Scalars['Boolean']['output'];
  vatResponsible?: Maybe<Scalars['Boolean']['output']>;
};

/** Versión del perfil fiscal: rige desde effectiveFrom hasta la siguiente */
export type StoreTaxProfileVersion = {
  __typename?: 'StoreTaxProfileVersion';
  actorId: Scalars['String']['output'];
  createdAt?: Maybe<Scalars['String']['output']>;
  effectiveFrom: Scalars['String']['output'];
  /** C3: productor de bienes exentos; null = sin declarar */
  exemptProducer?: Maybe<Scalars['Boolean']['output']>;
  /** D-11: responsable de INC; null = sin declarar */
  incResponsible?: Maybe<Scalars['Boolean']['output']>;
  isFranchise: Scalars['Boolean']['output'];
  previousTaxRegime?: Maybe<Scalars['String']['output']>;
  reason: Scalars['String']['output'];
  /** CURRENT (rige ahora) | SCHEDULED (programada) | PAST (rigió) | REPLACED (cancelada o reemplazada sin regir). Solo en storeLegalProfile */
  status?: Maybe<Scalars['String']['output']>;
  stpvId: Scalars['ID']['output'];
  taxRegime: Scalars['String']['output'];
  tradeName?: Maybe<Scalars['String']['output']>;
  /** C1: responsable de IVA; null = sin declarar */
  vatResponsible?: Maybe<Scalars['Boolean']['output']>;
};

export type SubModule = {
  __typename?: 'SubModule';
  smIcon?: Maybe<Scalars['String']['output']>;
  smId?: Maybe<Scalars['ID']['output']>;
  smName?: Maybe<Scalars['String']['output']>;
  smPath?: Maybe<Scalars['String']['output']>;
  smState?: Maybe<Scalars['Int']['output']>;
  view?: Maybe<Scalars['String']['output']>;
};

export type SubModuleInput = {
  smId?: InputMaybe<Scalars['ID']['input']>;
  smName?: InputMaybe<Scalars['String']['input']>;
  smPath?: InputMaybe<Scalars['String']['input']>;
  smState?: InputMaybe<Scalars['Int']['input']>;
};

export type SubModuleInputLineItem = {
  smId?: InputMaybe<Scalars['ID']['input']>;
  smName?: InputMaybe<Scalars['String']['input']>;
  smPath?: InputMaybe<Scalars['String']['input']>;
  smState?: InputMaybe<Scalars['Int']['input']>;
};

export type SubmitCashCountInput = {
  confirmedZero?: InputMaybe<Scalars['Boolean']['input']>;
  details: Array<CashDenominationInput>;
  idempotencyKey: Scalars['String']['input'];
  notes?: InputMaybe<Scalars['String']['input']>;
  phase: CashCountPhase;
  sessionId: Scalars['ID']['input'];
  version: Scalars['Int']['input'];
};

export type Subscription = {
  __typename?: 'Subscription';
  StockUpdatedAll?: Maybe<StockUpdatedByIdPayload>;
  StockUpdatedById: StockUpdatedByIdPayload;
  messageCreated?: Maybe<User>;
  newStore?: Maybe<Store>;
  numberIncremented?: Maybe<Scalars['Int']['output']>;
  productImportProgress: ProductImportProgress;
};


export type SubscriptionStockUpdatedAllArgs = {
  idStore?: InputMaybe<Scalars['String']['input']>;
};


export type SubscriptionStockUpdatedByIdArgs = {
  pId?: InputMaybe<Scalars['String']['input']>;
};


export type SubscriptionMessageCreatedArgs = {
  chatId: Scalars['ID']['input'];
};


export type SubscriptionProductImportProgressArgs = {
  jobId: Scalars['ID']['input'];
};

/** Nota crédito del proveedor: reduce la deuda (2205), el costo (1435/6135) y el IVA descontable. */
export type SupplierCreditNote = {
  __typename?: 'SupplierCreditNote';
  base: Scalars['String']['output'];
  deductible: Scalars['String']['output'];
  docNumber: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  invoiceId: Scalars['ID']['output'];
  issueDate: Scalars['String']['output'];
  lines: Array<SupplierCreditNoteLine>;
  number: Scalars['Int']['output'];
  reason: Scalars['String']['output'];
  tax: Scalars['String']['output'];
  thirdPartyId: Scalars['ID']['output'];
  total: Scalars['String']['output'];
};

export type SupplierCreditNoteInput = {
  docNumber: Scalars['String']['input'];
  invoiceId: Scalars['ID']['input'];
  issueDate: Scalars['String']['input'];
  lines: Array<SupplierCreditNoteLineInput>;
  reason: Scalars['String']['input'];
};

export type SupplierCreditNoteLine = {
  __typename?: 'SupplierCreditNoteLine';
  base: Scalars['String']['output'];
  inStock: Scalars['String']['output'];
  invoiceLineId: Scalars['ID']['output'];
  /** Unidades devueltas (0 = rebaja de precio). */
  qty: Scalars['Int']['output'];
  sold: Scalars['String']['output'];
  tax: Scalars['String']['output'];
  unitId: Scalars['ID']['output'];
};

export type SupplierCreditNoteLineInput = {
  base?: InputMaybe<Scalars['String']['input']>;
  invoiceLineId: Scalars['ID']['input'];
  qty: Scalars['Int']['input'];
};

export type SupplierCreditNotePayload = {
  __typename?: 'SupplierCreditNotePayload';
  code?: Maybe<Scalars['String']['output']>;
  creditNote?: Maybe<SupplierCreditNote>;
  message?: Maybe<Scalars['String']['output']>;
  success: Scalars['Boolean']['output'];
};

export type SupplierCreditNotesPayload = {
  __typename?: 'SupplierCreditNotesPayload';
  code?: Maybe<Scalars['String']['output']>;
  items: Array<SupplierCreditNote>;
  message?: Maybe<Scalars['String']['output']>;
  success: Scalars['Boolean']['output'];
};

export type SupplierInvoice = {
  __typename?: 'SupplierInvoice';
  accountingDate: Scalars['String']['output'];
  balance: Scalars['String']['output'];
  createdBy: Scalars['String']['output'];
  credited: Scalars['String']['output'];
  cufe?: Maybe<Scalars['String']['output']>;
  deductible: Scalars['String']['output'];
  docKind: Scalars['String']['output'];
  docNumber: Scalars['String']['output'];
  docPrefix: Scalars['String']['output'];
  dueDate: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  issueDate: Scalars['String']['output'];
  lines: Array<SupplierInvoiceLine>;
  nonRecoverable: Scalars['String']['output'];
  notes?: Maybe<Scalars['String']['output']>;
  number: Scalars['Int']['output'];
  paid: Scalars['String']['output'];
  status: Scalars['String']['output'];
  subtotal: Scalars['String']['output'];
  supplierName?: Maybe<Scalars['String']['output']>;
  tax: Scalars['String']['output'];
  thirdPartyId: Scalars['ID']['output'];
  total: Scalars['String']['output'];
  voidReason?: Maybe<Scalars['String']['output']>;
  voidedAt?: Maybe<Scalars['String']['output']>;
  voidedBy?: Maybe<Scalars['String']['output']>;
};

export type SupplierInvoiceInput = {
  cufe?: InputMaybe<Scalars['String']['input']>;
  docKind: Scalars['String']['input'];
  docNumber: Scalars['String']['input'];
  docPrefix?: InputMaybe<Scalars['String']['input']>;
  dueDate?: InputMaybe<Scalars['String']['input']>;
  issueDate: Scalars['String']['input'];
  lines: Array<SupplierInvoiceLineInput>;
  notes?: InputMaybe<Scalars['String']['input']>;
  thirdPartyId: Scalars['ID']['input'];
};

/** Línea de factura de proveedor: factura unidades de una recepción; resuelve IVA descontable y ajusta el costo provisional. */
export type SupplierInvoiceLine = {
  __typename?: 'SupplierInvoiceLine';
  base: Scalars['String']['output'];
  /** Ajuste de costo al inventario (con signo). */
  costAdjustment: Scalars['String']['output'];
  /** DEDUCTIBLE | NO_TAX | DOC_NOT_SUPPORTING | NOT_VAT_FAMILY | BUYER_NOT_VAT_RESPONSIBLE | RESTAURANT_INC | EXCLUDED_DESTINATION */
  deductReason: Scalars['String']['output'];
  deductible: Scalars['String']['output'];
  destination: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  lineNo: Scalars['Int']['output'];
  nonRecoverable: Scalars['String']['output'];
  provisional: Scalars['String']['output'];
  qty: Scalars['Int']['output'];
  receiptLineId: Scalars['ID']['output'];
  /** Ajuste de costo de unidades ya vendidas, al costo de ventas (con signo). */
  soldAdjustment: Scalars['String']['output'];
  tax: Scalars['String']['output'];
  taxCode?: Maybe<Scalars['String']['output']>;
  unitId: Scalars['ID']['output'];
  unitName?: Maybe<Scalars['String']['output']>;
  unitPrice: Scalars['String']['output'];
  unitType: Scalars['String']['output'];
};

export type SupplierInvoiceLineInput = {
  destination?: InputMaybe<Scalars['String']['input']>;
  qty: Scalars['Int']['input'];
  receiptLineId: Scalars['ID']['input'];
  taxAmount?: InputMaybe<Scalars['String']['input']>;
  taxCode?: InputMaybe<Scalars['String']['input']>;
  unitPrice: Scalars['String']['input'];
};

export type SupplierInvoicePayload = {
  __typename?: 'SupplierInvoicePayload';
  code?: Maybe<Scalars['String']['output']>;
  invoice?: Maybe<SupplierInvoice>;
  message?: Maybe<Scalars['String']['output']>;
  success: Scalars['Boolean']['output'];
};

/** Saldos abiertos de facturas a una fecha (acumulados, no del periodo). */
export type SupplierInvoiceSummary = {
  __typename?: 'SupplierInvoiceSummary';
  asOf: Scalars['String']['output'];
  dueSoonBalance: Scalars['String']['output'];
  dueSoonCount: Scalars['Int']['output'];
  dueSoonDays: Scalars['Int']['output'];
  openBalance: Scalars['String']['output'];
  openCount: Scalars['Int']['output'];
  overdueBalance: Scalars['String']['output'];
  overdueCount: Scalars['Int']['output'];
};

export type SupplierInvoiceSummaryPayload = {
  __typename?: 'SupplierInvoiceSummaryPayload';
  code?: Maybe<Scalars['String']['output']>;
  message?: Maybe<Scalars['String']['output']>;
  success: Scalars['Boolean']['output'];
  summary?: Maybe<SupplierInvoiceSummary>;
};

export type SupplierInvoiceTaxPreview = {
  __typename?: 'SupplierInvoiceTaxPreview';
  deductible: Scalars['String']['output'];
  /** Impuesto de líneas que el registro rechazaría; no suma al total. */
  excludedTax: Scalars['String']['output'];
  lines: Array<SupplierInvoiceTaxPreviewLine>;
  nonRecoverable: Scalars['String']['output'];
  /** Impuesto válido cuyo tratamiento espera la destinación. */
  pendingTax: Scalars['String']['output'];
  /** Hay rechazos o destinaciones pendientes: el total no es definitivo. */
  provisional: Scalars['Boolean']['output'];
  subtotal: Scalars['String']['output'];
  /** Responsabilidad de IVA del proveedor a la fecha de emisión; null sin proveedor o sin perfil. */
  supplierVatResponsible?: Maybe<Scalars['Boolean']['output']>;
  /** Impuestos válidos (sin los de líneas rechazadas). */
  tax: Scalars['String']['output'];
  tolerance: Scalars['String']['output'];
  total: Scalars['String']['output'];
};

export type SupplierInvoiceTaxPreviewInput = {
  docKind: Scalars['String']['input'];
  issueDate: Scalars['String']['input'];
  lines: Array<SupplierInvoiceTaxPreviewLineInput>;
  thirdPartyId?: InputMaybe<Scalars['ID']['input']>;
};

/** Vista previa tributaria de una línea con las reglas del registro (no escribe). */
export type SupplierInvoiceTaxPreviewLine = {
  __typename?: 'SupplierInvoiceTaxPreviewLine';
  base: Scalars['String']['output'];
  computed: Scalars['String']['output'];
  declared?: Maybe<Scalars['String']['output']>;
  deductReason: Scalars['String']['output'];
  deductible: Scalars['String']['output'];
  /** La destinación cambia el tratamiento del impuesto: el registro la exige. */
  destinationRequired: Scalars['Boolean']['output'];
  difference: Scalars['String']['output'];
  /** Código de rechazo del registro; con rechazo el impuesto de la línea no entra a los totales. */
  issue?: Maybe<Scalars['String']['output']>;
  key: Scalars['String']['output'];
  nonRecoverable: Scalars['String']['output'];
  tax: Scalars['String']['output'];
  withinTolerance: Scalars['Boolean']['output'];
};

export type SupplierInvoiceTaxPreviewLineInput = {
  destination?: InputMaybe<Scalars['String']['input']>;
  key: Scalars['String']['input'];
  qty: Scalars['Int']['input'];
  taxAmount?: InputMaybe<Scalars['String']['input']>;
  taxCode?: InputMaybe<Scalars['String']['input']>;
  unitPrice: Scalars['String']['input'];
};

export type SupplierInvoiceTaxPreviewPayload = {
  __typename?: 'SupplierInvoiceTaxPreviewPayload';
  code?: Maybe<Scalars['String']['output']>;
  message?: Maybe<Scalars['String']['output']>;
  preview?: Maybe<SupplierInvoiceTaxPreview>;
  success: Scalars['Boolean']['output'];
};

export type SupplierInvoicesPayload = {
  __typename?: 'SupplierInvoicesPayload';
  code?: Maybe<Scalars['String']['output']>;
  items: Array<SupplierInvoice>;
  message?: Maybe<Scalars['String']['output']>;
  success: Scalars['Boolean']['output'];
  total: Scalars['Int']['output'];
};

/** Antigüedad de saldos por proveedor y conciliación con el diario (2205 y 1330 por tercero). */
export type SupplierPayable = {
  __typename?: 'SupplierPayable';
  advances: Scalars['String']['output'];
  current: Scalars['String']['output'];
  days1to30: Scalars['String']['output'];
  days31to60: Scalars['String']['output'];
  days61to90: Scalars['String']['output'];
  /** Tipo y número de documento (p. ej. NIT 900123456-7). */
  document?: Maybe<Scalars['String']['output']>;
  /** Gastos a crédito con saldo (se pagan desde Gastos). */
  expenseCount: Scalars['Int']['output'];
  /** Facturas de proveedor con saldo (se pagan desde Cuentas por pagar). */
  invoiceCount: Scalars['Int']['output'];
  ledgerAdvances: Scalars['String']['output'];
  ledgerPayable: Scalars['String']['output'];
  oldestDueDate?: Maybe<Scalars['String']['output']>;
  openInvoices: Scalars['String']['output'];
  over90: Scalars['String']['output'];
  /** Saldo vencido: suma de los tramos 1–30 a +90. */
  overdue: Scalars['String']['output'];
  reconciled: Scalars['Boolean']['output'];
  supplierName?: Maybe<Scalars['String']['output']>;
  thirdPartyId: Scalars['ID']['output'];
  tradeName?: Maybe<Scalars['String']['output']>;
};

export type SupplierPayablesPayload = {
  __typename?: 'SupplierPayablesPayload';
  code?: Maybe<Scalars['String']['output']>;
  items: Array<SupplierPayable>;
  message?: Maybe<Scalars['String']['output']>;
  success: Scalars['Boolean']['output'];
  summary?: Maybe<SupplierPayablesSummary>;
  total: Scalars['Int']['output'];
};

/** Totales de toda la cartera del comercio; no dependen de la búsqueda, el filtro ni la página. */
export type SupplierPayablesSummary = {
  __typename?: 'SupplierPayablesSummary';
  advances: Scalars['String']['output'];
  current: Scalars['String']['output'];
  days1to30: Scalars['String']['output'];
  days31to60: Scalars['String']['output'];
  days61to90: Scalars['String']['output'];
  over90: Scalars['String']['output'];
  overdue: Scalars['String']['output'];
  suppliersWithAdvances: Scalars['Int']['output'];
  suppliersWithBalance: Scalars['Int']['output'];
  total: Scalars['String']['output'];
  unreconciled: Scalars['Int']['output'];
};

/** Pago a proveedor (banco o efectivo de caja). Lo no aplicado queda como anticipo (1330) del proveedor. */
export type SupplierPayment = {
  __typename?: 'SupplierPayment';
  accountingDate: Scalars['String']['output'];
  amount: Scalars['String']['output'];
  applications: Array<SupplierPaymentApplication>;
  applied: Scalars['String']['output'];
  createdBy: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  method: Scalars['String']['output'];
  number: Scalars['Int']['output'];
  reference?: Maybe<Scalars['String']['output']>;
  status: Scalars['String']['output'];
  supplierName?: Maybe<Scalars['String']['output']>;
  thirdPartyId: Scalars['ID']['output'];
  unapplied: Scalars['String']['output'];
  voidReason?: Maybe<Scalars['String']['output']>;
};

export type SupplierPaymentApplication = {
  __typename?: 'SupplierPaymentApplication';
  amount: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  invoiceId: Scalars['ID']['output'];
  invoiceNumber?: Maybe<Scalars['Int']['output']>;
  status: Scalars['String']['output'];
};

export type SupplierPaymentInput = {
  amount: Scalars['String']['input'];
  applications?: InputMaybe<Array<PaymentApplicationInput>>;
  /** CASH | BANK */
  method: Scalars['String']['input'];
  reference?: InputMaybe<Scalars['String']['input']>;
  sessionId?: InputMaybe<Scalars['ID']['input']>;
  thirdPartyId: Scalars['ID']['input'];
};

export type SupplierPaymentPayload = {
  __typename?: 'SupplierPaymentPayload';
  code?: Maybe<Scalars['String']['output']>;
  message?: Maybe<Scalars['String']['output']>;
  payment?: Maybe<SupplierPayment>;
  success: Scalars['Boolean']['output'];
};

export type SupplierPaymentsPayload = {
  __typename?: 'SupplierPaymentsPayload';
  code?: Maybe<Scalars['String']['output']>;
  items: Array<SupplierPayment>;
  message?: Maybe<Scalars['String']['output']>;
  success: Scalars['Boolean']['output'];
  total: Scalars['Int']['output'];
};

/** Referencia de compra de un producto a un proveedor. lastCost es informativo, nunca costo contable. */
export type SupplierProduct = {
  __typename?: 'SupplierProduct';
  /** Unidades de inventario por unidad de compra (entero). */
  conversionFactor: Scalars['Int']['output'];
  id: Scalars['ID']['output'];
  lastCost?: Maybe<Scalars['String']['output']>;
  preferred: Scalars['Boolean']['output'];
  purchaseUnit?: Maybe<Scalars['String']['output']>;
  supplierName?: Maybe<Scalars['String']['output']>;
  supplierSku?: Maybe<Scalars['String']['output']>;
  thirdPartyId: Scalars['ID']['output'];
  unitId: Scalars['ID']['output'];
  unitName?: Maybe<Scalars['String']['output']>;
  unitType: Scalars['String']['output'];
  updatedAt: Scalars['String']['output'];
};

export type SupplierProductCandidate = {
  __typename?: 'SupplierProductCandidate';
  barcode?: Maybe<Scalars['String']['output']>;
  categoryId?: Maybe<Scalars['ID']['output']>;
  categoryName?: Maybe<Scalars['String']['output']>;
  id: Scalars['ID']['output'];
  /** Nombre de archivo de la imagen; null si no tiene. */
  image?: Maybe<Scalars['String']['output']>;
  linked: Scalars['Boolean']['output'];
  name: Scalars['String']['output'];
  sku?: Maybe<Scalars['String']['output']>;
};

export type SupplierProductCandidatePage = {
  __typename?: 'SupplierProductCandidatePage';
  code?: Maybe<Scalars['String']['output']>;
  items: Array<SupplierProductCandidate>;
  message?: Maybe<Scalars['String']['output']>;
  nextCursor?: Maybe<Scalars['String']['output']>;
  success: Scalars['Boolean']['output'];
};

export type SupplierProductCount = {
  __typename?: 'SupplierProductCount';
  thirdPartyId: Scalars['ID']['output'];
  /** Artículos (productos y complementos) asociados al proveedor en este comercio. */
  total: Scalars['Int']['output'];
};

export type SupplierProductCountList = {
  __typename?: 'SupplierProductCountList';
  code?: Maybe<Scalars['String']['output']>;
  items: Array<SupplierProductCount>;
  message?: Maybe<Scalars['String']['output']>;
  success: Scalars['Boolean']['output'];
};

export type SupplierProductInput = {
  conversionFactor?: InputMaybe<Scalars['Int']['input']>;
  /** Rechaza una relación existente sin modificar sus datos. */
  createOnly?: InputMaybe<Scalars['Boolean']['input']>;
  preferred?: InputMaybe<Scalars['Boolean']['input']>;
  purchaseUnit?: InputMaybe<Scalars['String']['input']>;
  supplierSku?: InputMaybe<Scalars['String']['input']>;
  thirdPartyId: Scalars['ID']['input'];
  unitId: Scalars['ID']['input'];
  unitType: Scalars['String']['input'];
};

export type SupplierProductList = {
  __typename?: 'SupplierProductList';
  code?: Maybe<Scalars['String']['output']>;
  items: Array<SupplierProduct>;
  message?: Maybe<Scalars['String']['output']>;
  success: Scalars['Boolean']['output'];
  total: Scalars['Int']['output'];
};

export type SupplierProductPayload = {
  __typename?: 'SupplierProductPayload';
  code?: Maybe<Scalars['String']['output']>;
  message?: Maybe<Scalars['String']['output']>;
  success: Scalars['Boolean']['output'];
  supplierProduct?: Maybe<SupplierProduct>;
};

export enum SupplierProductSearchMode {
  /** Prefijo de nombre o SKU/código de barras exacto. */
  Any = 'ANY',
  Code = 'CODE',
  Name = 'NAME'
}

export type TableAssignee = {
  __typename?: 'TableAssignee';
  name?: Maybe<Scalars['String']['output']>;
  userId: Scalars['ID']['output'];
};

/** Operational status of a table, derived from its catalog state and its active session. */
export enum TableOperationalStatus {
  Available = 'AVAILABLE',
  Inactive = 'INACTIVE',
  Occupied = 'OCCUPIED',
  PaymentPending = 'PAYMENT_PENDING'
}

export type TableResponse = {
  __typename?: 'TableResponse';
  /** Business rule code (TABLE_NAME_TAKEN, TABLE_HAS_OPEN_SESSION, TABLE_INVALID_SEATS, …). */
  code?: Maybe<Scalars['String']['output']>;
  data?: Maybe<StoreTable>;
  errors?: Maybe<Array<Maybe<Errors>>>;
  message?: Maybe<Scalars['String']['output']>;
  success?: Maybe<Scalars['Boolean']['output']>;
};

/** An open tab on a table. consumedTotal − paidTotal = pendingTotal. */
export type TableSession = {
  __typename?: 'TableSession';
  /** Operational handler (shift change / re-assignment). Falls back to openedBy on legacy rows. */
  assignedTo?: Maybe<Scalars['String']['output']>;
  cancelReason?: Maybe<Scalars['String']['output']>;
  clientId?: Maybe<Scalars['ID']['output']>;
  closedAt?: Maybe<Scalars['String']['output']>;
  closedBy?: Maybe<Scalars['String']['output']>;
  consumedTotal: Scalars['String']['output'];
  guests?: Maybe<Scalars['Int']['output']>;
  itemCount: Scalars['Int']['output'];
  items: Array<TableSessionItem>;
  /** Tab this one was merged into (status MERGED). */
  mergedIntoSessionId?: Maybe<Scalars['ID']['output']>;
  note?: Maybe<Scalars['String']['output']>;
  openedAt: Scalars['String']['output'];
  openedBy: Scalars['String']['output'];
  orderCount: Scalars['Int']['output'];
  paidTotal: Scalars['String']['output'];
  pendingTotal: Scalars['String']['output'];
  saleId?: Maybe<Scalars['ID']['output']>;
  saleReference?: Maybe<Scalars['String']['output']>;
  sessionId: Scalars['ID']['output'];
  settledTotal?: Maybe<Scalars['String']['output']>;
  status: TableSessionStatus;
  tableId: Scalars['ID']['output'];
  /** Tables of the tab's group, own table first (floor and tableSession; null on mutation results). */
  tables?: Maybe<Array<GroupTable>>;
  updatedAt: Scalars['String']['output'];
  version: Scalars['Int']['output'];
};

export type TableSessionExtra = {
  __typename?: 'TableSessionExtra';
  exPid: Scalars['ID']['output'];
  name: Scalars['String']['output'];
  quantity: Scalars['Int']['output'];
  unitPrice: Scalars['String']['output'];
};

export type TableSessionExtraInput = {
  exPid: Scalars['ID']['input'];
  quantity: Scalars['Int']['input'];
};

/** A consumption line of a tab. Amounts are exact decimal strings (COP). */
export type TableSessionItem = {
  __typename?: 'TableSessionItem';
  addedAt: Scalars['String']['output'];
  addedBy: Scalars['String']['output'];
  comment?: Maybe<Scalars['String']['output']>;
  extras: Array<TableSessionExtra>;
  itemId: Scalars['ID']['output'];
  lineTotal: Scalars['String']['output'];
  optionals?: Maybe<Scalars['JSON']['output']>;
  orderNumber: Scalars['Int']['output'];
  pId: Scalars['ID']['output'];
  /** Current catalog product of the line (image, codes, tags, price and discount). Null if it no longer exists. */
  product?: Maybe<ProductFood>;
  /** Category name of the line's product. */
  productCategory?: Maybe<Scalars['String']['output']>;
  productName: Scalars['String']['output'];
  quantity: Scalars['Int']['output'];
  status: Scalars['String']['output'];
  unitPrice: Scalars['String']['output'];
  voidReason?: Maybe<Scalars['String']['output']>;
  voidedAt?: Maybe<Scalars['String']['output']>;
  voidedBy?: Maybe<Scalars['String']['output']>;
};

export type TableSessionItemInput = {
  comment?: InputMaybe<Scalars['String']['input']>;
  extras?: InputMaybe<Array<TableSessionExtraInput>>;
  optionals?: InputMaybe<Scalars['JSON']['input']>;
  pId: Scalars['ID']['input'];
  quantity: Scalars['Int']['input'];
};

export type TableSessionResult = {
  __typename?: 'TableSessionResult';
  code?: Maybe<Scalars['String']['output']>;
  /** Structured context of a rejection (e.g. TABLE_STOCK_UNAVAILABLE: unitType, unitId, name, requested, available, onHand, reserved). */
  details?: Maybe<Scalars['JSON']['output']>;
  message: Scalars['String']['output'];
  session?: Maybe<TableSession>;
  success: Scalars['Boolean']['output'];
};

export enum TableSessionStatus {
  Cancelled = 'CANCELLED',
  Closed = 'CLOSED',
  /** Its lines were merged into another tab (mergedIntoSessionId); never has a sale. */
  Merged = 'MERGED',
  Open = 'OPEN',
  PaymentPending = 'PAYMENT_PENDING'
}

export type TableSessionVersionInput = {
  expectedVersion?: InputMaybe<Scalars['Int']['input']>;
  requestKey?: InputMaybe<Scalars['String']['input']>;
  sessionId: Scalars['ID']['input'];
};

export type TagsProduct = {
  __typename?: 'TagsProduct';
  aName?: Maybe<Scalars['String']['output']>;
  idStore?: Maybe<Scalars['ID']['output']>;
  idUser?: Maybe<Scalars['ID']['output']>;
  nameTag?: Maybe<Scalars['String']['output']>;
  pId?: Maybe<Scalars['ID']['output']>;
  state?: Maybe<Scalars['Int']['output']>;
  tgId?: Maybe<Scalars['ID']['output']>;
};

export type TaxActivityRow = {
  __typename?: 'TaxActivityRow';
  activityCode?: Maybe<Scalars['String']['output']>;
  activityName: Scalars['String']['output'];
  concept: Scalars['String']['output'];
  eaId?: Maybe<Scalars['ID']['output']>;
  family: Scalars['String']['output'];
  label: Scalars['String']['output'];
  rate: Scalars['Float']['output'];
  saleCount: Scalars['Int']['output'];
  salesBase: Scalars['Money']['output'];
  salesTax: Scalars['Money']['output'];
  taxCode: Scalars['String']['output'];
};

export type TaxCategory = {
  __typename?: 'TaxCategory';
  alert?: Maybe<Scalars['String']['output']>;
  alertUntil?: Maybe<Scalars['String']['output']>;
  amountPerUnit?: Maybe<Scalars['Float']['output']>;
  code: Scalars['String']['output'];
  deductible: Scalars['Boolean']['output'];
  dianCode?: Maybe<Scalars['String']['output']>;
  family: Scalars['String']['output'];
  kind: Scalars['String']['output'];
  label: Scalars['String']['output'];
  rate?: Maybe<Scalars['Float']['output']>;
};

export type TaxCodeCount = {
  __typename?: 'TaxCodeCount';
  code: Scalars['String']['output'];
  count: Scalars['Int']['output'];
};

export type TaxFamilyTotal = {
  __typename?: 'TaxFamilyTotal';
  family: Scalars['String']['output'];
  netTax: Scalars['Money']['output'];
};

export type TaxProfileChangeInput = {
  pricesIncludeTax?: InputMaybe<Scalars['Boolean']['input']>;
  taxActivity?: InputMaybe<Scalars['String']['input']>;
  taxDefaultCode?: InputMaybe<Scalars['String']['input']>;
  taxEnabled?: InputMaybe<Scalars['Boolean']['input']>;
};

export type TaxProfileImpact = {
  __typename?: 'TaxProfileImpact';
  after: Array<TaxCodeCount>;
  before: Array<TaxCodeCount>;
  changed: Scalars['Int']['output'];
  total: Scalars['Int']['output'];
};

export type TaxReconciliation = {
  __typename?: 'TaxReconciliation';
  balanced: Scalars['Boolean']['output'];
  explanation?: Maybe<Scalars['String']['output']>;
  lines: Array<TaxReconciliationLine>;
  warning?: Maybe<Scalars['String']['output']>;
};

export type TaxReconciliationLine = {
  __typename?: 'TaxReconciliationLine';
  accountCode?: Maybe<Scalars['String']['output']>;
  concept: Scalars['String']['output'];
  difference: Scalars['Money']['output'];
  families: Array<Scalars['String']['output']>;
  ledgerNetTax: Scalars['Money']['output'];
  reportNetTax: Scalars['Money']['output'];
  timingAdjustment?: Maybe<Scalars['Money']['output']>;
  unexplainedDifference?: Maybe<Scalars['Money']['output']>;
};

export type TaxReport = {
  __typename?: 'TaxReport';
  byActivity?: Maybe<Array<TaxActivityRow>>;
  from: Scalars['String']['output'];
  reconciliation?: Maybe<TaxReconciliation>;
  refundsIncluded: Scalars['Boolean']['output'];
  rows: Array<TaxReportRow>;
  to: Scalars['String']['output'];
  totals: TaxReportTotals;
  unclassified?: Maybe<TaxUnclassifiedSummary>;
};

export type TaxReportRow = {
  __typename?: 'TaxReportRow';
  family: Scalars['String']['output'];
  kind: Scalars['String']['output'];
  label: Scalars['String']['output'];
  netBase: Scalars['Money']['output'];
  netTax: Scalars['Money']['output'];
  rate: Scalars['Float']['output'];
  refundBase: Scalars['Money']['output'];
  refundTax: Scalars['Money']['output'];
  saleCount: Scalars['Int']['output'];
  salesBase: Scalars['Money']['output'];
  salesTax: Scalars['Money']['output'];
  taxCode: Scalars['String']['output'];
};

export type TaxReportTotals = {
  __typename?: 'TaxReportTotals';
  byFamily: Array<TaxFamilyTotal>;
  netBase: Scalars['Money']['output'];
  netTax: Scalars['Money']['output'];
};

export type TaxUnclassifiedSummary = {
  __typename?: 'TaxUnclassifiedSummary';
  base: Scalars['Money']['output'];
  label: Scalars['String']['output'];
  lineCount: Scalars['Int']['output'];
  saleCount: Scalars['Int']['output'];
};

/** Tercero del comercio: proveedor y/o cliente identificado por documento. */
export type ThirdParty = {
  __typename?: 'ThirdParty';
  address?: Maybe<Scalars['String']['output']>;
  contactName?: Maybe<Scalars['String']['output']>;
  createdAt: Scalars['String']['output'];
  /** Responsabilidades tributarias vigentes hoy (America/Bogota). */
  currentProfile?: Maybe<ThirdPartyTaxProfile>;
  docNumber: Scalars['String']['output'];
  /** NIT | CC | CE | TI | PAS | PEP | PPT | DIE | NIT_EXT */
  docType: Scalars['String']['output'];
  /** Dígito de verificación (solo NIT), calculado por el backend. */
  dv?: Maybe<Scalars['String']['output']>;
  email?: Maybe<Scalars['String']['output']>;
  id: Scalars['ID']['output'];
  isCustomer: Scalars['Boolean']['output'];
  isSupplier: Scalars['Boolean']['output'];
  /** NATURAL | JURIDICA */
  kind: Scalars['String']['output'];
  /** Código DIVIPOLA del municipio (5 dígitos). */
  municipalityCode?: Maybe<Scalars['String']['output']>;
  name: Scalars['String']['output'];
  notes?: Maybe<Scalars['String']['output']>;
  /** Plazo de pago por defecto de sus facturas, en días. */
  paymentTermDays: Scalars['Int']['output'];
  phone?: Maybe<Scalars['String']['output']>;
  /** ACTIVE | ARCHIVED */
  status: Scalars['String']['output'];
  tradeName?: Maybe<Scalars['String']['output']>;
  updatedAt: Scalars['String']['output'];
};

export type ThirdPartyInput = {
  address?: InputMaybe<Scalars['String']['input']>;
  contactName?: InputMaybe<Scalars['String']['input']>;
  docNumber: Scalars['String']['input'];
  docType: Scalars['String']['input'];
  dv?: InputMaybe<Scalars['String']['input']>;
  email?: InputMaybe<Scalars['String']['input']>;
  isCustomer: Scalars['Boolean']['input'];
  isSupplier: Scalars['Boolean']['input'];
  kind: Scalars['String']['input'];
  municipalityCode?: InputMaybe<Scalars['String']['input']>;
  name: Scalars['String']['input'];
  notes?: InputMaybe<Scalars['String']['input']>;
  paymentTermDays?: InputMaybe<Scalars['Int']['input']>;
  phone?: InputMaybe<Scalars['String']['input']>;
  tradeName?: InputMaybe<Scalars['String']['input']>;
};

export type ThirdPartyPage = {
  __typename?: 'ThirdPartyPage';
  /** Totales con los mismos filtros, sin limitar al estado seleccionado. */
  activeTotal: Scalars['Int']['output'];
  archivedTotal: Scalars['Int']['output'];
  code?: Maybe<Scalars['String']['output']>;
  items: Array<ThirdParty>;
  message?: Maybe<Scalars['String']['output']>;
  success: Scalars['Boolean']['output'];
  total: Scalars['Int']['output'];
};

export type ThirdPartyPayload = {
  __typename?: 'ThirdPartyPayload';
  code?: Maybe<Scalars['String']['output']>;
  message?: Maybe<Scalars['String']['output']>;
  success: Scalars['Boolean']['output'];
  thirdParty?: Maybe<ThirdParty>;
};

export type ThirdPartyProfilesPayload = {
  __typename?: 'ThirdPartyProfilesPayload';
  code?: Maybe<Scalars['String']['output']>;
  message?: Maybe<Scalars['String']['output']>;
  profiles: Array<ThirdPartyTaxProfile>;
  success: Scalars['Boolean']['output'];
};

export type ThirdPartyTaxFlagsInput = {
  incResponsible: Scalars['Boolean']['input'];
  invoicingObligation: Scalars['Boolean']['input'];
  largeTaxpayer: Scalars['Boolean']['input'];
  selfWithholder: Scalars['Boolean']['input'];
  simpleRegime: Scalars['Boolean']['input'];
  /** AAAA-MM-DD; por defecto hoy. */
  validFrom?: InputMaybe<Scalars['String']['input']>;
  vatResponsible: Scalars['Boolean']['input'];
};

/** Responsabilidades tributarias del tercero con vigencia [validFrom, validTo). */
export type ThirdPartyTaxProfile = {
  __typename?: 'ThirdPartyTaxProfile';
  actorId: Scalars['String']['output'];
  createdAt: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  incResponsible: Scalars['Boolean']['output'];
  invoicingObligation: Scalars['Boolean']['output'];
  largeTaxpayer: Scalars['Boolean']['output'];
  reason: Scalars['String']['output'];
  selfWithholder: Scalars['Boolean']['output'];
  simpleRegime: Scalars['Boolean']['output'];
  validFrom: Scalars['String']['output'];
  validTo?: Maybe<Scalars['String']['output']>;
  vatResponsible: Scalars['Boolean']['output'];
};

export type ThirdPartyTaxProfileInput = {
  incResponsible: Scalars['Boolean']['input'];
  invoicingObligation: Scalars['Boolean']['input'];
  largeTaxpayer: Scalars['Boolean']['input'];
  reason: Scalars['String']['input'];
  selfWithholder: Scalars['Boolean']['input'];
  simpleRegime: Scalars['Boolean']['input'];
  /** AAAA-MM-DD, posterior a la última vigencia. */
  validFrom: Scalars['String']['input'];
  vatResponsible: Scalars['Boolean']['input'];
};

export type TotalSalesResult = {
  __typename?: 'TotalSalesResult';
  message: Scalars['String']['output'];
  netTotal?: Maybe<Scalars['Float']['output']>;
  success: Scalars['Boolean']['output'];
  totalDiscount?: Maybe<Scalars['Float']['output']>;
  totalRefunds?: Maybe<Scalars['Float']['output']>;
  totalSales?: Maybe<Scalars['Float']['output']>;
};

/** Datos para transferir la propiedad del comercio activo. */
export type TransferStoreOwnershipInput = {
  /** Nombre exacto del comercio, para confirmar. */
  confirmStoreName: Scalars['String']['input'];
  /** Empleado ACTIVO (con cuenta) que será el nuevo propietario. */
  eId: Scalars['ID']['input'];
  /** ...o un ID token de Google de su cuenta. */
  idToken?: InputMaybe<Scalars['String']['input']>;
  /** Confirmación de identidad del propietario actual: su contraseña... */
  password?: InputMaybe<Scalars['String']['input']>;
  /** Rol con el que el propietario actual se queda como empleado. Vacío: queda sin acceso. */
  previousOwnerRole?: InputMaybe<Scalars['ID']['input']>;
};

export type TransferStoreOwnershipNewOwner = {
  __typename?: 'TransferStoreOwnershipNewOwner';
  email: Scalars['String']['output'];
  name: Scalars['String']['output'];
  userId: Scalars['ID']['output'];
};

export type TransferStoreOwnershipResult = {
  __typename?: 'TransferStoreOwnershipResult';
  idStore: Scalars['ID']['output'];
  newOwner: TransferStoreOwnershipNewOwner;
  previousOwnerKeepsAccess: Scalars['Boolean']['output'];
  success: Scalars['Boolean']['output'];
};

export type TransferTableSessionInput = {
  expectedVersion?: InputMaybe<Scalars['Int']['input']>;
  requestKey?: InputMaybe<Scalars['String']['input']>;
  sessionId: Scalars['ID']['input'];
  toTableId: Scalars['ID']['input'];
};

export type TrialBalance = {
  __typename?: 'TrialBalance';
  /** Avisos de las cuentas de dinero al corte (banco en negativo, fondos pendientes de liquidación). Nunca suman cuentas entre sí. */
  alerts: Array<MoneyAlert>;
  /** True when total debits equal total credits. */
  balanced: Scalars['Boolean']['output'];
  from: Scalars['String']['output'];
  rows: Array<TrialBalanceRow>;
  to: Scalars['String']['output'];
  totalCredit: Scalars['String']['output'];
  totalDebit: Scalars['String']['output'];
};

export type TrialBalanceRow = {
  __typename?: 'TrialBalanceRow';
  accountId: Scalars['ID']['output'];
  code: Scalars['String']['output'];
  credit: Scalars['String']['output'];
  creditBalance: Scalars['String']['output'];
  debit: Scalars['String']['output'];
  debitBalance: Scalars['String']['output'];
  name: Scalars['String']['output'];
  type: Scalars['String']['output'];
};

export type TypeFeature = {
  __typename?: 'TypeFeature';
  thpDatCre?: Maybe<Scalars['String']['output']>;
  thpDatMod?: Maybe<Scalars['String']['output']>;
  thpIcon?: Maybe<Scalars['String']['output']>;
  thpId: Scalars['ID']['output'];
  thpName?: Maybe<Scalars['String']['output']>;
  thpState?: Maybe<Scalars['String']['output']>;
};

/** R4.01 (PRD-19): productos sin taxCode propio; heredan inheritedTaxCode del perfil fiscal de la tienda. */
export type UnclassifiedProductsPage = {
  __typename?: 'UnclassifiedProductsPage';
  inheritedTaxCode?: Maybe<Scalars['String']['output']>;
  max: Scalars['Int']['output'];
  page: Scalars['Int']['output'];
  products: Array<ProductFood>;
  taxEnabled: Scalars['Boolean']['output'];
  total: Scalars['Int']['output'];
};

export type UnlinkTableInput = {
  expectedVersion?: InputMaybe<Scalars['Int']['input']>;
  requestKey?: InputMaybe<Scalars['String']['input']>;
  sessionId: Scalars['ID']['input'];
  tableId: Scalars['ID']['input'];
};

export type UnprofitableProduct = {
  __typename?: 'UnprofitableProduct';
  id: Scalars['ID']['output'];
  marginPct?: Maybe<Scalars['Float']['output']>;
  name?: Maybe<Scalars['String']['output']>;
  profit?: Maybe<Scalars['Float']['output']>;
  verdict: Scalars['String']['output'];
};

export type UnprofitableProducts = {
  __typename?: 'UnprofitableProducts';
  items: Array<UnprofitableProduct>;
  /** El periodo tuvo ventas con impuesto: el ingreso por producto queda null y su veredicto, desconocido. */
  taxedPeriod: Scalars['Boolean']['output'];
  total: Scalars['Int']['output'];
  /** Productos con ventas cuyo veredicto no se puede calcular (impuesto sin base por producto o costo incompleto). */
  unknown: Scalars['Int']['output'];
};

/** R7.10: cambia la cuenta de un concepto. Solo afecta asientos futuros; queda en la bitácora de mapeos. */
export type UpdateAccountingMappingInput = {
  accountId: Scalars['ID']['input'];
  concept: Scalars['String']['input'];
  reason: Scalars['String']['input'];
};

export type UpdateDeliveryMethodInput = {
  active?: InputMaybe<Scalars['Boolean']['input']>;
  allowFeeOverride?: InputMaybe<Scalars['Boolean']['input']>;
  defaultFee?: InputMaybe<Scalars['String']['input']>;
  name?: InputMaybe<Scalars['String']['input']>;
};

export type UpdateModuleOrderInput = {
  mId: Scalars['ID']['input'];
  mPriority?: InputMaybe<Scalars['Float']['input']>;
};

export type UpdateModuleOrderPayload = {
  __typename?: 'UpdateModuleOrderPayload';
  errors?: Maybe<Array<Maybe<Errors>>>;
  message: Scalars['String']['output'];
  modules?: Maybe<Array<Maybe<Module>>>;
  success: Scalars['Boolean']['output'];
};

/** Input used to update an existing order status type */
export type UpdateOrderStatusTypeInput = {
  backgroundColor?: InputMaybe<Scalars['String']['input']>;
  color?: InputMaybe<Scalars['String']['input']>;
  description?: InputMaybe<Scalars['String']['input']>;
  idStatus: Scalars['ID']['input'];
  name?: InputMaybe<Scalars['String']['input']>;
  priority?: InputMaybe<Scalars['Int']['input']>;
  state?: InputMaybe<Scalars['Int']['input']>;
};

export type UpdatePaymentMethodInput = {
  icon?: InputMaybe<Scalars['String']['input']>;
  mIcon?: InputMaybe<Scalars['Int']['input']>;
  mState?: InputMaybe<Scalars['Int']['input']>;
  name?: InputMaybe<Scalars['String']['input']>;
  paymentPriority?: InputMaybe<Scalars['Int']['input']>;
  state?: InputMaybe<Scalars['String']['input']>;
};

/** Input required to update an existing role. */
export type UpdateRoleInput = {
  description?: InputMaybe<Scalars['String']['input']>;
  name?: InputMaybe<Scalars['String']['input']>;
  permissions?: InputMaybe<Scalars['JSON']['input']>;
};

/** Response returned after updating or removing roles. */
export type UpdateRoleResponse = {
  __typename?: 'UpdateRoleResponse';
  affectedCount?: Maybe<Scalars['Int']['output']>;
  data?: Maybe<Roles>;
  errors?: Maybe<Array<Maybe<Errors>>>;
  message?: Maybe<Scalars['String']['output']>;
  success?: Maybe<Scalars['Boolean']['output']>;
};

export type UpdateTableSessionInput = {
  clientId?: InputMaybe<Scalars['ID']['input']>;
  expectedVersion?: InputMaybe<Scalars['Int']['input']>;
  guests?: InputMaybe<Scalars['Int']['input']>;
  note?: InputMaybe<Scalars['String']['input']>;
  requestKey?: InputMaybe<Scalars['String']['input']>;
  sessionId: Scalars['ID']['input'];
};

export type UpsertConfigurationInput = {
  componentName: Scalars['String']['input'];
  description?: InputMaybe<Scalars['String']['input']>;
  key: Scalars['String']['input'];
  scope: ConfigurationScope;
  value: Scalars['JSON']['input'];
};

export type User = {
  __typename?: 'User';
  ULocation?: Maybe<Scalars['String']['output']>;
  associateStore?: Maybe<Scalars['JSON']['output']>;
  avatar?: Maybe<Scalars['String']['output']>;
  createdAt: Scalars['DateTime']['output'];
  description?: Maybe<Scalars['String']['output']>;
  email: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  idRole?: Maybe<Scalars['ID']['output']>;
  lastName?: Maybe<Scalars['String']['output']>;
  name: Scalars['String']['output'];
  password?: Maybe<Scalars['String']['output']>;
  role?: Maybe<Roles>;
  siteWeb?: Maybe<Scalars['String']['output']>;
  uPhoNum?: Maybe<Scalars['String']['output']>;
  uState?: Maybe<Scalars['String']['output']>;
  uToken?: Maybe<Scalars['String']['output']>;
  upIdeDoc?: Maybe<Scalars['String']['output']>;
  upLat?: Maybe<Scalars['String']['output']>;
  upLon?: Maybe<Scalars['String']['output']>;
  updatedAt: Scalars['DateTime']['output'];
  username?: Maybe<Scalars['String']['output']>;
};

export type VerifyCancellationProviderSettlementInput = {
  operationId: Scalars['ID']['input'];
  /** Referencia del extracto o portal del proveedor (tarjeta, transferencia, billetera). */
  providerReference: Scalars['String']['input'];
  /** Importe liquidado en unidades mínimas; debe ser exactamente el de la devolución. */
  settledAmountMinor: Scalars['String']['input'];
  /** Fecha de liquidación según el proveedor (ISO 8601, no futura). */
  settledAt: Scalars['String']['input'];
};

export type VoidTableSessionItemInput = {
  expectedVersion?: InputMaybe<Scalars['Int']['input']>;
  itemId: Scalars['ID']['input'];
  reason: Scalars['String']['input'];
  requestKey?: InputMaybe<Scalars['String']['input']>;
  sessionId: Scalars['ID']['input'];
};

export type WeeklyStockChange = {
  __typename?: 'WeeklyStockChange';
  /** NO_HISTORY, NO_REFERENCE, NO_ACTIVITY, NEW_ACTIVITY, INCREASED, DECREASED or UNCHANGED. */
  comparisonStatus: Scalars['String']['output'];
  historyPartial: Scalars['Boolean']['output'];
  isCurrent: Scalars['Boolean']['output'];
  /** True for the current week or a partially observed first week. */
  isPartial: Scalars['Boolean']['output'];
  /** Undefined on a zero or unknown baseline. Never clamped. */
  percentageChange?: Maybe<Scalars['Float']['output']>;
  /** Immediately preceding fully observed week; null when unavailable. */
  prevTotalOut?: Maybe<Scalars['Int']['output']>;
  /** Recorded outgoing units; null when no history is available. */
  totalOut?: Maybe<Scalars['Int']['output']>;
  /** Sunday in the same calendar (YYYY-MM-DD). */
  weekEnd: Scalars['String']['output'];
  /** Monday in the business calendar (YYYY-MM-DD). */
  weekStart?: Maybe<Scalars['String']['output']>;
};

/** Resultado de crear una campaña (se envía en segundo plano). code: SENDER_NOT_AVAILABLE | INVALID_INPUT | CAMPAIGN_RUNNING | SESSION_NOT_READY | SERVICE_UNAVAILABLE | UNCONFIRMED | RATE_LIMITED (límite por hora del comercio) | UNKNOWN. */
export type WhatsappCampaignResult = {
  __typename?: 'WhatsappCampaignResult';
  campaignId?: Maybe<Scalars['Int']['output']>;
  code?: Maybe<Scalars['String']['output']>;
  message: Scalars['String']['output'];
  queued: Scalars['Int']['output'];
  success: Scalars['Boolean']['output'];
  totalContacts: Scalars['Int']['output'];
};

/** Persona del WhatsApp del comercio que puede importarse como cliente. */
export type WhatsappContact = {
  __typename?: 'WhatsappContact';
  alreadyClient: Scalars['Boolean']['output'];
  /** Número como quedaría en clientes (celulares de Colombia sin 57; otros con +). */
  displayPhone: Scalars['String']['output'];
  /** Nombre guardado en la agenda del teléfono. */
  name?: Maybe<Scalars['String']['output']>;
  /** Dígitos con indicativo, como lo identifica WhatsApp. */
  phone: Scalars['String']['output'];
  /** Nombre que la persona puso en su perfil de WhatsApp. */
  pushname?: Maybe<Scalars['String']['output']>;
  /** Guardado en la agenda (false: solo hay un chat). */
  saved: Scalars['Boolean']['output'];
};

/** Resultado de importar contactos. code: INVALID_INPUT | SENDER_NOT_AVAILABLE | SESSION_NOT_READY | SERVICE_UNAVAILABLE | SAVE_FAILED (no se creó ninguno) | UNKNOWN. */
export type WhatsappContactImportResult = {
  __typename?: 'WhatsappContactImportResult';
  code?: Maybe<Scalars['String']['output']>;
  created: Scalars['Int']['output'];
  /** No son números válidos o no están entre los contactos de la sesión. */
  invalid: Scalars['Int']['output'];
  message: Scalars['String']['output'];
  /** Ya eran clientes del comercio: no se modificaron. */
  skipped: Scalars['Int']['output'];
  success: Scalars['Boolean']['output'];
};

/** code: SENDER_NOT_AVAILABLE | SESSION_NOT_READY | SERVICE_UNAVAILABLE | UNKNOWN. */
export type WhatsappContactsResult = {
  __typename?: 'WhatsappContactsResult';
  code?: Maybe<Scalars['String']['output']>;
  contacts: Array<WhatsappContact>;
  message: Scalars['String']['output'];
  success: Scalars['Boolean']['output'];
};

export type WhatsappRecipient = {
  __typename?: 'WhatsappRecipient';
  /** Número como se lee (celulares de Colombia sin 57). */
  displayPhone: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  name?: Maybe<Scalars['String']['output']>;
  /** Número para enviar (+57…); null si el servicio no puede entregarle (solo celulares de Colombia). */
  phone?: Maybe<Scalars['String']['output']>;
  /** Solo contactos de WhatsApp: guardado en la agenda (false: solo un chat). */
  saved?: Maybe<Scalars['Boolean']['output']>;
  sendable: Scalars['Boolean']['output'];
};

export enum WhatsappRecipientSource {
  /** Clientes del comercio con número. */
  Clients = 'CLIENTS',
  /** Contactos guardados y chats individuales del WhatsApp del comercio. */
  Whatsapp = 'WHATSAPP'
}

/** code: SENDER_NOT_AVAILABLE | SESSION_NOT_READY | SERVICE_UNAVAILABLE | UNKNOWN (solo origen WHATSAPP). */
export type WhatsappRecipientsResult = {
  __typename?: 'WhatsappRecipientsResult';
  code?: Maybe<Scalars['String']['output']>;
  message: Scalars['String']['output'];
  recipients: Array<WhatsappRecipient>;
  success: Scalars['Boolean']['output'];
  /** Hay más coincidencias que el límite: afina la búsqueda. */
  truncated: Scalars['Boolean']['output'];
};

/** Resultado de un envío manual. code: SENDER_NOT_AVAILABLE | INVALID_INPUT | INVALID_PHONE | NUMBER_NOT_ON_WHATSAPP | SESSION_NOT_READY | SERVICE_UNAVAILABLE | UNCONFIRMED (no reenviar sin verificar) | RATE_LIMITED (límite por hora del comercio) | UNKNOWN. */
export type WhatsappSendResult = {
  __typename?: 'WhatsappSendResult';
  code?: Maybe<Scalars['String']['output']>;
  message: Scalars['String']['output'];
  success: Scalars['Boolean']['output'];
};

/** Remitente de WhatsApp disponible para el usuario en el comercio activo. */
export type WhatsappSender = {
  __typename?: 'WhatsappSender';
  canManage: Scalars['Boolean']['output'];
  /** Causa del último fallo: LOGGED_OUT | AUTH_FAILURE | QR_TIMEOUT | LAUNCH_TIMEOUT | SYNC_TIMEOUT | PROFILE_LOCKED | BLOCKED | CONFLICT | BROWSER_CLOSED | TRANSIENT | PROFILE_MISSING (null si no hay). */
  failureKind?: Maybe<Scalars['String']['output']>;
  /** ok | degraded (navegador abierto pero WhatsApp sin conexión, p. ej. sin internet). */
  health?: Maybe<Scalars['String']['output']>;
  id: Scalars['ID']['output'];
  /** Mensajes recibidos por la sesión desde que arrancó el servicio (null con versiones anteriores). */
  incomingMessages?: Maybe<Scalars['Int']['output']>;
  label: Scalars['String']['output'];
  lastStatusAt?: Maybe<Scalars['DateTime']['output']>;
  /** Credenciales guardadas en este equipo (no requiere escanear de nuevo). */
  linked?: Maybe<Scalars['Boolean']['output']>;
  /** Próximo intento automático de reconexión. */
  nextRetryAt?: Maybe<Scalars['String']['output']>;
  /** Aviso del resultado de la última operación. */
  notice?: Maybe<Scalars['String']['output']>;
  /** Mensajes enviados por la sesión desde que arrancó el servicio (null con versiones anteriores). */
  outgoingMessages?: Maybe<Scalars['Int']['output']>;
  /** stopped | queued | starting | qr_required | authenticated | ready | reconnecting | reauth_required | error (null con versiones anteriores del servicio). */
  phase?: Maybe<Scalars['String']['output']>;
  phone?: Maybe<Scalars['String']['output']>;
  /** Solo se entrega a quien puede administrar la sesión. */
  qr?: Maybe<Scalars['String']['output']>;
  /** Aumenta con cada QR nuevo (solo para quien administra la sesión). */
  qrGeneration?: Maybe<Scalars['Int']['output']>;
  ready: Scalars['Boolean']['output'];
  /** WhatsApp revocó o rechazó la vinculación: solo un nuevo escaneo la restablece. */
  reauthRequired: Scalars['Boolean']['output'];
  scope: WhatsappSessionScope;
  /** disconnected | connecting | qr_pending | authenticated | ready | unavailable */
  status: Scalars['String']['output'];
};

export enum WhatsappSessionScope {
  /** Número corporativo del comercio. */
  Store = 'STORE',
  /** Número personal del usuario autenticado dentro del comercio. */
  User = 'USER'
}

export type WithdrawPendingSaleCancellationInput = {
  idempotencyKey: Scalars['String']['input'];
  reason: Scalars['String']['input'];
  refundId: Scalars['ID']['input'];
};

export type CatProducts = {
  __typename?: 'catProducts';
  ProDescription?: Maybe<Scalars['String']['output']>;
  ProImage?: Maybe<Scalars['String']['output']>;
  carProId?: Maybe<Scalars['ID']['output']>;
  createdAt?: Maybe<Scalars['DateTime']['output']>;
  eaId?: Maybe<Scalars['ID']['output']>;
  idStore?: Maybe<Scalars['ID']['output']>;
  pName?: Maybe<Scalars['String']['output']>;
  pState?: Maybe<Scalars['Int']['output']>;
  taxCode?: Maybe<Scalars['String']['output']>;
  updatedAt?: Maybe<Scalars['DateTime']['output']>;
};

export type CatProductsWithProduct = {
  __typename?: 'catProductsWithProduct';
  ProDescription?: Maybe<Scalars['String']['output']>;
  ProImage?: Maybe<Scalars['String']['output']>;
  carProId?: Maybe<Scalars['ID']['output']>;
  createdAt?: Maybe<Scalars['DateTime']['output']>;
  eaId?: Maybe<Scalars['ID']['output']>;
  idStore?: Maybe<Scalars['ID']['output']>;
  pName?: Maybe<Scalars['String']['output']>;
  pState?: Maybe<Scalars['Int']['output']>;
  productFoodsAll?: Maybe<Array<Maybe<ProductFood>>>;
  taxCode?: Maybe<Scalars['String']['output']>;
  totalCount?: Maybe<Scalars['Int']['output']>;
  updatedAt?: Maybe<Scalars['DateTime']['output']>;
};

/** Context error */
export type ContextError = {
  __typename?: 'contextError';
  key?: Maybe<Scalars['String']['output']>;
  label?: Maybe<Scalars['String']['output']>;
  limit?: Maybe<Scalars['Int']['output']>;
  /** stock.insufficient: catalog name of the unit (null when unknown). */
  name?: Maybe<Scalars['String']['output']>;
  onHand?: Maybe<Scalars['Int']['output']>;
  /** stock.insufficient: unit and breakdown (existencias / reservadas) to fix the cart line. */
  pId?: Maybe<Scalars['String']['output']>;
  reserved?: Maybe<Scalars['Int']['output']>;
  /** stock.insufficient: PRODUCT or EXTRA (null when unknown). */
  unitType?: Maybe<Scalars['String']['output']>;
  value?: Maybe<Scalars['Int']['output']>;
};

export type CustomTotalAndCatProductsWithProduct = {
  __typename?: 'customTotalAndCatProductsWithProduct';
  catProductsWithProduct?: Maybe<Array<Maybe<CatProductsWithProduct>>>;
  totalCount?: Maybe<Scalars['Int']['output']>;
};

/** Errors */
export type Errors = {
  __typename?: 'errors';
  context?: Maybe<ContextError>;
  message?: Maybe<Scalars['String']['output']>;
  path?: Maybe<Array<Maybe<Scalars['String']['output']>>>;
  type?: Maybe<Scalars['String']['output']>;
};

export enum TypeDiscount {
  Amount = 'AMOUNT',
  Percent = 'PERCENT'
}



export type ResolverTypeWrapper<T> = Promise<T> | T;


export type ResolverWithResolve<TResult, TParent, TContext, TArgs> = {
  resolve: ResolverFn<TResult, TParent, TContext, TArgs>;
};
export type Resolver<TResult, TParent = Record<PropertyKey, never>, TContext = Record<PropertyKey, never>, TArgs = Record<PropertyKey, never>> = ResolverFn<TResult, TParent, TContext, TArgs> | ResolverWithResolve<TResult, TParent, TContext, TArgs>;

export type ResolverFn<TResult, TParent, TContext, TArgs> = (
  parent: TParent,
  args: TArgs,
  context: TContext,
  info: GraphQLResolveInfo
) => Promise<TResult> | TResult;

export type SubscriptionSubscribeFn<TResult, TParent, TContext, TArgs> = (
  parent: TParent,
  args: TArgs,
  context: TContext,
  info: GraphQLResolveInfo
) => AsyncIterable<TResult> | Promise<AsyncIterable<TResult>>;

export type SubscriptionResolveFn<TResult, TParent, TContext, TArgs> = (
  parent: TParent,
  args: TArgs,
  context: TContext,
  info: GraphQLResolveInfo
) => TResult | Promise<TResult>;

export interface SubscriptionSubscriberObject<TResult, TKey extends string, TParent, TContext, TArgs> {
  subscribe: SubscriptionSubscribeFn<{ [key in TKey]: TResult }, TParent, TContext, TArgs>;
  resolve?: SubscriptionResolveFn<TResult, { [key in TKey]: TResult }, TContext, TArgs>;
}

export interface SubscriptionResolverObject<TResult, TParent, TContext, TArgs> {
  subscribe: SubscriptionSubscribeFn<any, TParent, TContext, TArgs>;
  resolve: SubscriptionResolveFn<TResult, any, TContext, TArgs>;
}

export type SubscriptionObject<TResult, TKey extends string, TParent, TContext, TArgs> =
  | SubscriptionSubscriberObject<TResult, TKey, TParent, TContext, TArgs>
  | SubscriptionResolverObject<TResult, TParent, TContext, TArgs>;

export type SubscriptionResolver<TResult, TKey extends string, TParent = Record<PropertyKey, never>, TContext = Record<PropertyKey, never>, TArgs = Record<PropertyKey, never>> =
  | ((...args: any[]) => SubscriptionObject<TResult, TKey, TParent, TContext, TArgs>)
  | SubscriptionObject<TResult, TKey, TParent, TContext, TArgs>;

export type TypeResolveFn<TTypes, TParent = Record<PropertyKey, never>, TContext = Record<PropertyKey, never>> = (
  parent: TParent,
  context: TContext,
  info: GraphQLResolveInfo
) => Maybe<TTypes> | Promise<Maybe<TTypes>>;

export type IsTypeOfResolverFn<T = Record<PropertyKey, never>, TContext = Record<PropertyKey, never>> = (obj: T, context: TContext, info: GraphQLResolveInfo) => boolean | Promise<boolean>;

export type NextResolverFn<T> = () => Promise<T>;

export type DirectiveResolverFn<TResult = Record<PropertyKey, never>, TParent = Record<PropertyKey, never>, TContext = Record<PropertyKey, never>, TArgs = Record<PropertyKey, never>> = (
  next: NextResolverFn<TResult>,
  parent: TParent,
  args: TArgs,
  context: TContext,
  info: GraphQLResolveInfo
) => TResult | Promise<TResult>;




/** Mapping of interface types */
export type ResolversInterfaceTypes<_RefType extends Record<string, unknown>> = {
  DeliveryFinancialTerms:
    | ( DeliveryQuote )
    | ( SaleDelivery )
  ;
};

/** Mapping between all available schema types and the resolvers types */
export type ResolversTypes = {
  AcceptInvitationResponse: ResolverTypeWrapper<AcceptInvitationResponse>;
  AccessRole: ResolverTypeWrapper<AccessRole>;
  AccountingAccount: ResolverTypeWrapper<AccountingAccount>;
  AddOrderNotePayload: ResolverTypeWrapper<AddOrderNotePayload>;
  AddTableSessionItemsInput: AddTableSessionItemsInput;
  AdjustInventoryStockInput: AdjustInventoryStockInput;
  AdjustInventoryStockResult: ResolverTypeWrapper<AdjustInventoryStockResult>;
  AppConfiguration: ResolverTypeWrapper<AppConfiguration>;
  ApproveCashCloseInput: ApproveCashCloseInput;
  Area: ResolverTypeWrapper<Area>;
  AssignTableSessionInput: AssignTableSessionInput;
  AuthPayload: ResolverTypeWrapper<AuthPayload>;
  AvailableProduct: ResolverTypeWrapper<AvailableProduct>;
  BoardActorEmployment: BoardActorEmployment;
  Boolean: ResolverTypeWrapper<Scalars['Boolean']['output']>;
  CancelSaleRefundInput: CancelSaleRefundInput;
  CancelTableSessionInput: CancelTableSessionInput;
  CancelUnpaidOrderInput: CancelUnpaidOrderInput;
  CashCountHistoryView: ResolverTypeWrapper<CashCountHistoryView>;
  CashCountPhase: CashCountPhase;
  CashCountView: ResolverTypeWrapper<CashCountView>;
  CashDenominationInput: CashDenominationInput;
  CashManagementContext: ResolverTypeWrapper<CashManagementContext>;
  CashManualMovementType: CashManualMovementType;
  CashMovementGroup: ResolverTypeWrapper<CashMovementGroup>;
  CashMovementView: ResolverTypeWrapper<CashMovementView>;
  CashOpeningSource: CashOpeningSource;
  CashPaymentGroup: ResolverTypeWrapper<CashPaymentGroup>;
  CashPaymentMethodView: ResolverTypeWrapper<CashPaymentMethodView>;
  CashRegisterAvailability: CashRegisterAvailability;
  CashRegisterInput: CashRegisterInput;
  CashRegisterView: ResolverTypeWrapper<CashRegisterView>;
  CashSchemaStatus: ResolverTypeWrapper<CashSchemaStatus>;
  CashSessionPaymentPolicy: ResolverTypeWrapper<CashSessionPaymentPolicy>;
  CashSessionReconciliation: ResolverTypeWrapper<CashSessionReconciliation>;
  CashSessionView: ResolverTypeWrapper<CashSessionView>;
  CashUnlinkedSale: ResolverTypeWrapper<CashUnlinkedSale>;
  CashUnlinkedSales: ResolverTypeWrapper<CashUnlinkedSales>;
  CatStore: ResolverTypeWrapper<CatStore>;
  CatalogImage: ResolverTypeWrapper<CatalogImage>;
  CatalogImageEntity: CatalogImageEntity;
  CatalogImagesResponse: ResolverTypeWrapper<CatalogImagesResponse>;
  CategoryPaginationMeta: ResolverTypeWrapper<CategoryPaginationMeta>;
  CategoryProductImage: ResolverTypeWrapper<CategoryProductImage>;
  CategoryProductsPaginatedResult: ResolverTypeWrapper<CategoryProductsPaginatedResult>;
  City: ResolverTypeWrapper<City>;
  ClientMutationResponse: ResolverTypeWrapper<ClientMutationResponse>;
  ClientStatusCounts: ResolverTypeWrapper<ClientStatusCounts>;
  Clients: ResolverTypeWrapper<Clients>;
  ConfigurationBulkItemInput: ConfigurationBulkItemInput;
  ConfigurationBulkMutationResponse: ResolverTypeWrapper<ConfigurationBulkMutationResponse>;
  ConfigurationEvent: ResolverTypeWrapper<ConfigurationEvent>;
  ConfigurationEventSource: ConfigurationEventSource;
  ConfigurationEventType: ConfigurationEventType;
  ConfigurationMutationResponse: ResolverTypeWrapper<ConfigurationMutationResponse>;
  ConfigurationResetResponse: ResolverTypeWrapper<ConfigurationResetResponse>;
  ConfigurationScope: ConfigurationScope;
  ConfirmExternalSaleCancellationInput: ConfirmExternalSaleCancellationInput;
  ConfirmExternalSaleRefundInput: ConfirmExternalSaleRefundInput;
  Country: ResolverTypeWrapper<Country>;
  CreateDeliveryMethodInput: CreateDeliveryMethodInput;
  CreateFilterConfigInput: CreateFilterConfigInput;
  CreateGoalInput: CreateGoalInput;
  CreatePaymentMethodInput: CreatePaymentMethodInput;
  CreateRoleResponse: ResolverTypeWrapper<CreateRoleResponse>;
  CreateUserInput: CreateUserInput;
  DashboardCategorySlice: ResolverTypeWrapper<DashboardCategorySlice>;
  DashboardChartKind: DashboardChartKind;
  DashboardComponent: ResolverTypeWrapper<DashboardComponent>;
  DashboardComponentInput: DashboardComponentInput;
  DashboardComponentUpdateInput: DashboardComponentUpdateInput;
  DashboardFilterInput: DashboardFilterInput;
  DashboardKpiMetric: ResolverTypeWrapper<DashboardKpiMetric>;
  DashboardMetricCoverage: ResolverTypeWrapper<DashboardMetricCoverage>;
  DashboardMetricDefinition: ResolverTypeWrapper<DashboardMetricDefinition>;
  DashboardMetricGroup: DashboardMetricGroup;
  DashboardMetricTotal: ResolverTypeWrapper<DashboardMetricTotal>;
  DashboardMetricUnit: DashboardMetricUnit;
  DashboardMetricValue: ResolverTypeWrapper<DashboardMetricValue>;
  DashboardProfitability: ResolverTypeWrapper<DashboardProfitability>;
  DashboardProfitabilityRow: ResolverTypeWrapper<DashboardProfitabilityRow>;
  DashboardRange: ResolverTypeWrapper<DashboardRange>;
  DashboardRecentOrder: ResolverTypeWrapper<DashboardRecentOrder>;
  DashboardRecentOrdersPage: ResolverTypeWrapper<DashboardRecentOrdersPage>;
  DashboardSalesByCategory: ResolverTypeWrapper<DashboardSalesByCategory>;
  DashboardSalesTrend: ResolverTypeWrapper<DashboardSalesTrend>;
  DashboardSummary: ResolverTypeWrapper<DashboardSummary>;
  DashboardTopProduct: ResolverTypeWrapper<DashboardTopProduct>;
  DashboardTrendPoint: ResolverTypeWrapper<DashboardTrendPoint>;
  DateTime: ResolverTypeWrapper<Scalars['DateTime']['output']>;
  DeleteStorePayload: ResolverTypeWrapper<DeleteStorePayload>;
  DeletedProductOption: ResolverTypeWrapper<DeletedProductOption>;
  DeliveryCashPayoutInput: DeliveryCashPayoutInput;
  DeliveryFinancialTerms: ResolverTypeWrapper<ResolversInterfaceTypes<ResolversTypes>['DeliveryFinancialTerms']>;
  DeliveryMethod: ResolverTypeWrapper<DeliveryMethod>;
  DeliveryMode: DeliveryMode;
  DeliveryParty: DeliveryParty;
  DeliveryProvider: DeliveryProvider;
  DeliveryQuote: ResolverTypeWrapper<DeliveryQuote>;
  DeliveryStatus: DeliveryStatus;
  Department: ResolverTypeWrapper<Department>;
  DevicePairingCode: ResolverTypeWrapper<DevicePairingCode>;
  DevicePairingSettings: ResolverTypeWrapper<DevicePairingSettings>;
  DeviceUser: ResolverTypeWrapper<DeviceUser>;
  DeviceUserInput: DeviceUserInput;
  DeviceUserResponse: ResolverTypeWrapper<DeviceUserResponse>;
  DirectPurchaseInput: DirectPurchaseInput;
  DirectPurchaseLineInput: DirectPurchaseLineInput;
  DisableProductInventoryInput: DisableProductInventoryInput;
  DisableProductInventoryResult: ResolverTypeWrapper<DisableProductInventoryResult>;
  DiscountInput: DiscountInput;
  EconomicActivity: ResolverTypeWrapper<EconomicActivity>;
  EditExtProductFoodOptionalInput: EditExtProductFoodOptionalInput;
  EditExtProductFoodSubOptionalInput: EditExtProductFoodSubOptionalInput;
  EmployeeAccessChallenge: ResolverTypeWrapper<EmployeeAccessChallenge>;
  EmployeeAccessChallengeChannel: EmployeeAccessChallengeChannel;
  EmployeeAccessLock: ResolverTypeWrapper<EmployeeAccessLock>;
  EmployeeAccessLockReason: EmployeeAccessLockReason;
  EmployeeAccessMethod: EmployeeAccessMethod;
  EmployeeAccessMethods: ResolverTypeWrapper<EmployeeAccessMethods>;
  EmployeeAccessPreview: ResolverTypeWrapper<EmployeeAccessPreview>;
  EmployeeAccessState: ResolverTypeWrapper<EmployeeAccessState>;
  EmployeeAccessStatus: EmployeeAccessStatus;
  EmployeeAccessUser: ResolverTypeWrapper<EmployeeAccessUser>;
  EmployeeActivityItem: ResolverTypeWrapper<EmployeeActivityItem>;
  EmployeeActivityResponse: ResolverTypeWrapper<EmployeeActivityResponse>;
  EmployeeCashSession: ResolverTypeWrapper<EmployeeCashSession>;
  EmployeeCashSessionDetail: ResolverTypeWrapper<EmployeeCashSessionDetail>;
  EmployeeCashSessionEvent: ResolverTypeWrapper<EmployeeCashSessionEvent>;
  EmployeeCashSessionTotals: ResolverTypeWrapper<EmployeeCashSessionTotals>;
  EmployeeCashSessionsPage: ResolverTypeWrapper<EmployeeCashSessionsPage>;
  EmployeeInvitation: ResolverTypeWrapper<EmployeeInvitation>;
  EmployeeMember: ResolverTypeWrapper<EmployeeMember>;
  EmployeeMembersResponse: ResolverTypeWrapper<EmployeeMembersResponse>;
  EmployeeRoleRef: ResolverTypeWrapper<EmployeeRoleRef>;
  EmployeeRoleUpdate: ResolverTypeWrapper<EmployeeRoleUpdate>;
  EmployeeSalesAnalytics: ResolverTypeWrapper<EmployeeSalesAnalytics>;
  EmployeeSalesCount: ResolverTypeWrapper<EmployeeSalesCount>;
  EmployeeSalesDay: ResolverTypeWrapper<EmployeeSalesDay>;
  EmployeeSalesHour: ResolverTypeWrapper<EmployeeSalesHour>;
  EmployeeSalesMoneyGroup: ResolverTypeWrapper<EmployeeSalesMoneyGroup>;
  EmployeeSalesRefunds: ResolverTypeWrapper<EmployeeSalesRefunds>;
  EmployeeStatus: EmployeeStatus;
  EmployeesAffected: ResolverTypeWrapper<EmployeesAffected>;
  Expense: ResolverTypeWrapper<Expense>;
  ExpenseCategoriesPayload: ResolverTypeWrapper<ExpenseCategoriesPayload>;
  ExpenseCategory: ResolverTypeWrapper<ExpenseCategory>;
  ExpenseCategoryTotal: ResolverTypeWrapper<ExpenseCategoryTotal>;
  ExpenseInput: ExpenseInput;
  ExpenseLine: ResolverTypeWrapper<ExpenseLine>;
  ExpenseLineInput: ExpenseLineInput;
  ExpensePage: ResolverTypeWrapper<ExpensePage>;
  ExpensePagePayload: ResolverTypeWrapper<ExpensePagePayload>;
  ExpensePayload: ResolverTypeWrapper<ExpensePayload>;
  ExpensePayment: ResolverTypeWrapper<ExpensePayment>;
  ExpensePaymentInput: ExpensePaymentInput;
  ExpenseSummary: ResolverTypeWrapper<ExpenseSummary>;
  ExpenseSummaryPayload: ResolverTypeWrapper<ExpenseSummaryPayload>;
  ExtProductFood: ResolverTypeWrapper<ExtProductFood>;
  ExtProductFoodInput: ExtProductFoodInput;
  ExtProductFoodOptional: ResolverTypeWrapper<ExtProductFoodOptional>;
  ExtProductFoodOptionalInput: ExtProductFoodOptionalInput;
  ExtProductFoodSubOptional: ResolverTypeWrapper<ExtProductFoodSubOptional>;
  ExtProductFoodSubOptionalInput: ExtProductFoodSubOptionalInput;
  ExtraProductImage: ResolverTypeWrapper<ExtraProductImage>;
  Feature: ResolverTypeWrapper<Feature>;
  FilterConfig: ResolverTypeWrapper<FilterConfig>;
  FilterGroup: ResolverTypeWrapper<FilterGroup>;
  FilterGroupInput: FilterGroupInput;
  FilterTab: ResolverTypeWrapper<FilterTab>;
  FilterTabInput: FilterTabInput;
  FilterValue: ResolverTypeWrapper<FilterValue>;
  FilterValueInput: FilterValueInput;
  FinalizeCashCloseInput: FinalizeCashCloseInput;
  FinancialActivityItem: ResolverTypeWrapper<FinancialActivityItem>;
  FinancialActivityKind: FinancialActivityKind;
  FinancialActivityScope: FinancialActivityScope;
  FinancialPaymentKind: FinancialPaymentKind;
  FindProductByBarcodeResult: ResolverTypeWrapper<FindProductByBarcodeResult>;
  Float: ResolverTypeWrapper<Scalars['Float']['output']>;
  FloorLayoutInput: FloorLayoutInput;
  FloorLayoutResult: ResolverTypeWrapper<FloorLayoutResult>;
  FloorTable: ResolverTypeWrapper<FloorTable>;
  GeneralLedger: ResolverTypeWrapper<GeneralLedger>;
  GeneralLedgerMovement: ResolverTypeWrapper<GeneralLedgerMovement>;
  GeneratedEmployeeAccess: ResolverTypeWrapper<GeneratedEmployeeAccess>;
  GoalData: ResolverTypeWrapper<GoalData>;
  GoodsReceipt: ResolverTypeWrapper<GoodsReceipt>;
  GoodsReceiptInput: GoodsReceiptInput;
  GoodsReceiptLine: ResolverTypeWrapper<GoodsReceiptLine>;
  GoodsReceiptLineInput: GoodsReceiptLineInput;
  GoodsReceiptMovement: ResolverTypeWrapper<GoodsReceiptMovement>;
  GoodsReceiptMovementsPayload: ResolverTypeWrapper<GoodsReceiptMovementsPayload>;
  GoodsReceiptPayload: ResolverTypeWrapper<GoodsReceiptPayload>;
  GoodsReceiptsPayload: ResolverTypeWrapper<GoodsReceiptsPayload>;
  GoodsReceiptsSummary: ResolverTypeWrapper<GoodsReceiptsSummary>;
  GoodsReceiptsSummaryPayload: ResolverTypeWrapper<GoodsReceiptsSummaryPayload>;
  GroupTable: ResolverTypeWrapper<GroupTable>;
  IArea: IArea;
  IAvailableProduct: IAvailableProduct;
  IBanner: IBanner;
  ICatStore: ICatStore;
  ICategories: ICategories;
  ICity: ICity;
  IClients: IClients;
  ICountry: ICountry;
  ID: ResolverTypeWrapper<Scalars['ID']['output']>;
  IDeleteCountries: IDeleteCountries;
  IDeleteProductFood: IDeleteProductFood;
  IDepartment: IDepartment;
  IEditCountries: IEditCountries;
  IEditDepartments: IEditDepartments;
  IEditMunicipalities: IEditMunicipalities;
  IFeature: IFeature;
  IFileImageProductFood: IFileImageProductFood;
  IID_SUB: Iid_Sub;
  IID_SUB_ITEMS: Iid_Sub_Items;
  ILineItemsExtraFinal: ILineItemsExtraFinal;
  ILineItemsIds: ILineItemsIds;
  IParamsPriority: IParamsPriority;
  IResponseData: ResolverTypeWrapper<IResponseData>;
  IResponseMultipleTag: ResolverTypeWrapper<IResponseMultipleTag>;
  IResponseTag: ResolverTypeWrapper<IResponseTag>;
  IRole: IRole;
  IShoppingCart: IShoppingCart;
  IStore: IStore;
  IStoreLegal: IStoreLegal;
  IStoreLegalProfileUpdate: IStoreLegalProfileUpdate;
  ITag: ITag;
  ITstoreSchedule: ITstoreSchedule;
  ITypeFeature: ITypeFeature;
  InputCatProducts: InputCatProducts;
  InputExtProductFood: InputExtProductFood;
  InputExtProductFoodOptional: InputExtProductFoodOptional;
  InputExtProductFoodSubOptional: InputExtProductFoodSubOptional;
  InputManageStock: InputManageStock;
  InputProductFood: InputProductFood;
  InputRestockProduct: InputRestockProduct;
  Int: ResolverTypeWrapper<Scalars['Int']['output']>;
  InventoryCommitment: ResolverTypeWrapper<InventoryCommitment>;
  InventoryCommitmentHandler: ResolverTypeWrapper<InventoryCommitmentHandler>;
  InventoryCommitmentLocation: ResolverTypeWrapper<InventoryCommitmentLocation>;
  InventoryCommitmentLocationDetail: ResolverTypeWrapper<InventoryCommitmentLocationDetail>;
  InventoryCommitmentLocator: ResolverTypeWrapper<InventoryCommitmentLocator>;
  InventoryEntryContext: ResolverTypeWrapper<InventoryEntryContext>;
  InventoryEntryOrigin: InventoryEntryOrigin;
  InventoryOpeningLineInput: InventoryOpeningLineInput;
  InventoryOpeningPayload: ResolverTypeWrapper<InventoryOpeningPayload>;
  InventoryUnitInput: InventoryUnitInput;
  InventoryValuation: ResolverTypeWrapper<InventoryValuation>;
  InventoryValuationsPayload: ResolverTypeWrapper<InventoryValuationsPayload>;
  InvitationChannel: InvitationChannel;
  InvitationDelivery: ResolverTypeWrapper<InvitationDelivery>;
  InvitationPreview: ResolverTypeWrapper<InvitationPreview>;
  InvitationSender: InvitationSender;
  InviteEmployeeInput: InviteEmployeeInput;
  InviteEmployeeResponse: ResolverTypeWrapper<InviteEmployeeResponse>;
  IsStoreSchedule: IsStoreSchedule;
  JSON: ResolverTypeWrapper<Scalars['JSON']['output']>;
  JoinTablesInput: JoinTablesInput;
  JournalEntry: ResolverTypeWrapper<JournalEntry>;
  JournalEntryLine: ResolverTypeWrapper<JournalEntryLine>;
  LicenseCheckout: ResolverTypeWrapper<LicenseCheckout>;
  LicenseCheckoutAttempt: ResolverTypeWrapper<LicenseCheckoutAttempt>;
  LicensePlanPrice: ResolverTypeWrapper<LicensePlanPrice>;
  LicenseStatus: ResolverTypeWrapper<LicenseStatus>;
  LineItemsIdPro: LineItemsIdPro;
  MainComputer: ResolverTypeWrapper<MainComputer>;
  ManageStockProduct: ResolverTypeWrapper<ManageStockProduct>;
  ManagedUnit: ResolverTypeWrapper<ManagedUnit>;
  ManagedUnitsPagination: ResolverTypeWrapper<ManagedUnitsPagination>;
  Module: ResolverTypeWrapper<Module>;
  ModuleInput: ModuleInput;
  ModuleInputLineItem: ModuleInputLineItem;
  Money: ResolverTypeWrapper<Scalars['Money']['output']>;
  MoneyAlert: ResolverTypeWrapper<MoneyAlert>;
  MoneyAlertCode: MoneyAlertCode;
  MoveOrderBoardInput: MoveOrderBoardInput;
  MoveTableSessionItemsInput: MoveTableSessionItemsInput;
  Municipality: ResolverTypeWrapper<Municipality>;
  Mutation: ResolverTypeWrapper<Record<PropertyKey, never>>;
  MyAccess: ResolverTypeWrapper<MyAccess>;
  MyPendingInvitation: ResolverTypeWrapper<MyPendingInvitation>;
  MyPendingInvitationsPage: ResolverTypeWrapper<MyPendingInvitationsPage>;
  MyStore: ResolverTypeWrapper<MyStore>;
  OpenCashSessionInput: OpenCashSessionInput;
  OpenTableSessionInput: OpenTableSessionInput;
  OperationPolicyView: ResolverTypeWrapper<OperationPolicyView>;
  OrderBoardActor: ResolverTypeWrapper<OrderBoardActor>;
  OrderBoardColumn: ResolverTypeWrapper<OrderBoardColumn>;
  OrderBoardColumnKind: OrderBoardColumnKind;
  OrderBoardColumnSortPayload: ResolverTypeWrapper<OrderBoardColumnSortPayload>;
  OrderBoardHistoryItem: ResolverTypeWrapper<OrderBoardHistoryItem>;
  OrderBoardHistoryPage: ResolverTypeWrapper<OrderBoardHistoryPage>;
  OrderBoardHistoryPayload: ResolverTypeWrapper<OrderBoardHistoryPayload>;
  OrderBoardMovePayload: ResolverTypeWrapper<OrderBoardMovePayload>;
  OrderBoardMoveResult: ResolverTypeWrapper<OrderBoardMoveResult>;
  OrderBoardSortMode: OrderBoardSortMode;
  OrderNote: ResolverTypeWrapper<OrderNote>;
  OrderNotesPayload: ResolverTypeWrapper<OrderNotesPayload>;
  OrderPapu: ResolverTypeWrapper<OrderPapu>;
  OrderStatusCategory: OrderStatusCategory;
  OrderStatusPriorityInput: OrderStatusPriorityInput;
  OrderStatusResponse: ResolverTypeWrapper<OrderStatusResponse>;
  OrderStatusType: ResolverTypeWrapper<OrderStatusType>;
  OrderStatusTypeInput: OrderStatusTypeInput;
  OrderTotals: ResolverTypeWrapper<OrderTotals>;
  OrderWorkflow: ResolverTypeWrapper<OrderWorkflow>;
  OrderWorkflowStatus: ResolverTypeWrapper<OrderWorkflowStatus>;
  OrderWorkflowTransition: ResolverTypeWrapper<OrderWorkflowTransition>;
  OrderWorkflowTransitionInput: OrderWorkflowTransitionInput;
  Pagination: ResolverTypeWrapper<Pagination>;
  PairedDevice: ResolverTypeWrapper<PairedDevice>;
  PairedDeviceUser: ResolverTypeWrapper<PairedDeviceUser>;
  PasswordSetupLinkResponse: ResolverTypeWrapper<PasswordSetupLinkResponse>;
  PaymentApplicationInput: PaymentApplicationInput;
  PaymentMethod: ResolverTypeWrapper<PaymentMethod>;
  PendingReceiptLine: ResolverTypeWrapper<PendingReceiptLine>;
  PendingReceiptLinesPayload: ResolverTypeWrapper<PendingReceiptLinesPayload>;
  PendingSale: ResolverTypeWrapper<PendingSale>;
  PendingSaleInput: PendingSaleInput;
  PendingSaleRefund: ResolverTypeWrapper<PendingSaleRefund>;
  PendingSaleResult: ResolverTypeWrapper<PendingSaleResult>;
  PermissionCatalog: ResolverTypeWrapper<PermissionCatalog>;
  PermissionViewDefinition: ResolverTypeWrapper<PermissionViewDefinition>;
  PreviousCashFloat: ResolverTypeWrapper<PreviousCashFloat>;
  PrintReceiptSampleResponse: ResolverTypeWrapper<PrintReceiptSampleResponse>;
  PrintSaleTicketResponse: ResolverTypeWrapper<PrintSaleTicketResponse>;
  PrinterDevice: ResolverTypeWrapper<PrinterDevice>;
  PrinterDeviceProfile: ResolverTypeWrapper<PrinterDeviceProfile>;
  PrinterOverview: ResolverTypeWrapper<PrinterOverview>;
  PrinterProfileInput: PrinterProfileInput;
  PrinterProfileProvenance: ResolverTypeWrapper<PrinterProfileProvenance>;
  PrinterRoleAssignment: ResolverTypeWrapper<PrinterRoleAssignment>;
  PrinterSettingsInput: PrinterSettingsInput;
  PrinterTestResult: ResolverTypeWrapper<PrinterTestResult>;
  ProductDisableImpact: ResolverTypeWrapper<ProductDisableImpact>;
  ProductDisableImpactUnit: ResolverTypeWrapper<ProductDisableImpactUnit>;
  ProductFood: ResolverTypeWrapper<ProductFood>;
  ProductFoodsResultAll: ResolverTypeWrapper<ProductFoodsResultAll>;
  ProductImportAction: ProductImportAction;
  ProductImportBulkPatch: ProductImportBulkPatch;
  ProductImportDocument: ResolverTypeWrapper<ProductImportDocument>;
  ProductImportDocumentInput: ProductImportDocumentInput;
  ProductImportExistingDecision: ProductImportExistingDecision;
  ProductImportField: ProductImportField;
  ProductImportFile: ResolverTypeWrapper<ProductImportFile>;
  ProductImportIssue: ResolverTypeWrapper<ProductImportIssue>;
  ProductImportIssueLevel: ProductImportIssueLevel;
  ProductImportJob: ResolverTypeWrapper<ProductImportJob>;
  ProductImportJobPage: ResolverTypeWrapper<ProductImportJobPage>;
  ProductImportJobPayload: ResolverTypeWrapper<ProductImportJobPayload>;
  ProductImportMatch: ResolverTypeWrapper<ProductImportMatch>;
  ProductImportNameCount: ResolverTypeWrapper<ProductImportNameCount>;
  ProductImportProfit: ResolverTypeWrapper<ProductImportProfit>;
  ProductImportProfitStatus: ProductImportProfitStatus;
  ProductImportProgress: ResolverTypeWrapper<ProductImportProgress>;
  ProductImportQuantityMode: ProductImportQuantityMode;
  ProductImportReport: ResolverTypeWrapper<ProductImportReport>;
  ProductImportRow: ResolverTypeWrapper<ProductImportRow>;
  ProductImportRowFilter: ProductImportRowFilter;
  ProductImportRowInput: ProductImportRowInput;
  ProductImportRowKind: ProductImportRowKind;
  ProductImportRowPage: ResolverTypeWrapper<ProductImportRowPage>;
  ProductImportRowPatch: ProductImportRowPatch;
  ProductImportRowState: ProductImportRowState;
  ProductImportStatus: ProductImportStatus;
  ProductImportStockMode: ProductImportStockMode;
  ProductImportSummary: ResolverTypeWrapper<ProductImportSummary>;
  ProductImportTaxBucket: ResolverTypeWrapper<ProductImportTaxBucket>;
  ProductImportTemplateFormat: ProductImportTemplateFormat;
  ProductInventoryFilter: ProductInventoryFilter;
  ProductInventorySummary: ResolverTypeWrapper<ProductInventorySummary>;
  ProductMovement: ResolverTypeWrapper<ProductMovement>;
  ProductProfitability: ResolverTypeWrapper<ProductProfitability>;
  ProductProfitabilityHistory: ResolverTypeWrapper<ProductProfitabilityHistory>;
  ProductProfitabilityPeriod: ResolverTypeWrapper<ProductProfitabilityPeriod>;
  ProductProfitabilityReason: ResolverTypeWrapper<ProductProfitabilityReason>;
  ProductProfitabilityRecommendation: ResolverTypeWrapper<ProductProfitabilityRecommendation>;
  ProductProfitabilityReplacement: ResolverTypeWrapper<ProductProfitabilityReplacement>;
  ProductProfitabilityTrendPoint: ResolverTypeWrapper<ProductProfitabilityTrendPoint>;
  ProductProfitabilityUnit: ResolverTypeWrapper<ProductProfitabilityUnit>;
  ProductSalesByMonth: ResolverTypeWrapper<ProductSalesByMonth>;
  ProductSalesMonth: ResolverTypeWrapper<ProductSalesMonth>;
  ProductStockMovement: ResolverTypeWrapper<ProductStockMovement>;
  ProductStockMovementsMonth: ResolverTypeWrapper<ProductStockMovementsMonth>;
  ProductStockStatus: ProductStockStatus;
  ProductTaxChange: ResolverTypeWrapper<ProductTaxChange>;
  ProductTaxChangePage: ResolverTypeWrapper<ProductTaxChangePage>;
  ProductTaxPreview: ResolverTypeWrapper<ProductTaxPreview>;
  ProfitAndLoss: ResolverTypeWrapper<ProfitAndLoss>;
  PurchaseOrder: ResolverTypeWrapper<PurchaseOrder>;
  PurchaseOrderInput: PurchaseOrderInput;
  PurchaseOrderLine: ResolverTypeWrapper<PurchaseOrderLine>;
  PurchaseOrderLineInput: PurchaseOrderLineInput;
  PurchaseOrderPage: ResolverTypeWrapper<PurchaseOrderPage>;
  PurchaseOrderPayload: ResolverTypeWrapper<PurchaseOrderPayload>;
  PurchaseOrderSummary: ResolverTypeWrapper<PurchaseOrderSummary>;
  PurchaseOrderSummaryPayload: ResolverTypeWrapper<PurchaseOrderSummaryPayload>;
  PurchaseResult: ResolverTypeWrapper<PurchaseResult>;
  PurchaseReturnPayload: ResolverTypeWrapper<PurchaseReturnPayload>;
  PurchaseTrendPayload: ResolverTypeWrapper<PurchaseTrendPayload>;
  PurchaseTrendPoint: ResolverTypeWrapper<PurchaseTrendPoint>;
  Query: ResolverTypeWrapper<Record<PropertyKey, never>>;
  QuoteSaleDeliveryInput: QuoteSaleDeliveryInput;
  ReceiptPreviewLine: ResolverTypeWrapper<ReceiptPreviewLine>;
  ReceiptTemplateDraft: ReceiptTemplateDraft;
  ReceiptTemplateSettings: ResolverTypeWrapper<ReceiptTemplateSettings>;
  ReceiptTicketPreview: ResolverTypeWrapper<ReceiptTicketPreview>;
  Recipe: ResolverTypeWrapper<Recipe>;
  RecipeLine: ResolverTypeWrapper<RecipeLine>;
  RecipeLineInput: RecipeLineInput;
  RecipePayload: ResolverTypeWrapper<RecipePayload>;
  ReclassifyUnclassifiedChargesInput: ReclassifyUnclassifiedChargesInput;
  ReconciliationCalculated: ResolverTypeWrapper<ReconciliationCalculated>;
  ReconciliationGroup: ResolverTypeWrapper<ReconciliationGroup>;
  ReconciliationPaymentAudit: ResolverTypeWrapper<ReconciliationPaymentAudit>;
  ReconciliationRecorded: ResolverTypeWrapper<ReconciliationRecorded>;
  ReconciliationRow: ResolverTypeWrapper<ReconciliationRow>;
  ReconciliationSettlement: ResolverTypeWrapper<ReconciliationSettlement>;
  ReconciliationStatus: ReconciliationStatus;
  ReconciliationSummary: ResolverTypeWrapper<ReconciliationSummary>;
  RecordCashMovementInput: RecordCashMovementInput;
  RecountCashCloseInput: RecountCashCloseInput;
  RecoverStuckSaleCancellationInput: RecoverStuckSaleCancellationInput;
  RedeemEmployeeAccessInput: RedeemEmployeeAccessInput;
  RedeemEmployeeAccessResponse: ResolverTypeWrapper<RedeemEmployeeAccessResponse>;
  RefundCashIneligibleReason: RefundCashIneligibleReason;
  RefundCashOption: ResolverTypeWrapper<RefundCashOption>;
  RefundSettlementAudit: ResolverTypeWrapper<RefundSettlementAudit>;
  RefundSettlementLedger: ResolverTypeWrapper<RefundSettlementLedger>;
  RefundSettlementSummary: ResolverTypeWrapper<RefundSettlementSummary>;
  RegisterBannerResponse: ResolverTypeWrapper<RegisterBannerResponse>;
  RegisterCancellationCreditNoteInput: RegisterCancellationCreditNoteInput;
  RegisterInventoryEntryInput: RegisterInventoryEntryInput;
  RegisterInventoryEntryResult: ResolverTypeWrapper<RegisterInventoryEntryResult>;
  ReleaseAnomalousCommitmentsInput: ReleaseAnomalousCommitmentsInput;
  ReleaseAnomalousCommitmentsResult: ResolverTypeWrapper<ReleaseAnomalousCommitmentsResult>;
  ReleasedAnomalyOrigin: ResolverTypeWrapper<ReleasedAnomalyOrigin>;
  ReportCatalogCategory: ResolverTypeWrapper<ReportCatalogCategory>;
  ReportCatalogResponse: ResolverTypeWrapper<ReportCatalogResponse>;
  ReportDefinition: ResolverTypeWrapper<ReportDefinition>;
  ReportDownloadResponse: ResolverTypeWrapper<ReportDownloadResponse>;
  ReportErrorEntry: ResolverTypeWrapper<ReportErrorEntry>;
  ReportExportInput: ReportExportInput;
  ReportFieldDefinition: ResolverTypeWrapper<ReportFieldDefinition>;
  ReportFilterDefinition: ResolverTypeWrapper<ReportFilterDefinition>;
  ReportFilterOption: ResolverTypeWrapper<ReportFilterOption>;
  ReportFormat: ReportFormat;
  ReportJob: ResolverTypeWrapper<ReportJob>;
  ReportJobListResponse: ResolverTypeWrapper<ReportJobListResponse>;
  ReportJobResponse: ResolverTypeWrapper<ReportJobResponse>;
  RequestCancellationManualReviewInput: RequestCancellationManualReviewInput;
  RequestFullSaleCancellationInput: RequestFullSaleCancellationInput;
  RequestSaleRefundInput: RequestSaleRefundInput;
  ResolvedConfiguration: ResolverTypeWrapper<ResolvedConfiguration>;
  Response: ResolverTypeWrapper<Response>;
  ResponseAllOrderStatusTypes: ResolverTypeWrapper<ResponseAllOrderStatusTypes>;
  ResponseAllTags: ResolverTypeWrapper<ResponseAllTags>;
  ResponseAvailableProduct: ResolverTypeWrapper<ResponseAvailableProduct>;
  ResponseCategoryProduct: ResolverTypeWrapper<ResponseCategoryProduct>;
  ResponseCategoryProductImage: ResolverTypeWrapper<ResponseCategoryProductImage>;
  ResponseClient: ResolverTypeWrapper<ResponseClient>;
  ResponseClients: ResolverTypeWrapper<ResponseClients>;
  ResponseDashboardComponent: ResolverTypeWrapper<ResponseDashboardComponent>;
  ResponseExtProduct: ResolverTypeWrapper<ResponseExtProduct>;
  ResponseExtProductFoodSubOptional: ResolverTypeWrapper<ResponseExtProductFoodSubOptional>;
  ResponseExtraProductImage: ResolverTypeWrapper<ResponseExtraProductImage>;
  ResponseGoal: ResolverTypeWrapper<ResponseGoal>;
  ResponseManageStock: ResolverTypeWrapper<ResponseManageStock>;
  ResponseManagedUnitsInStock: ResolverTypeWrapper<ResponseManagedUnitsInStock>;
  ResponseMessageImageProduct: ResolverTypeWrapper<ResponseMessageImageProduct>;
  ResponseOrderStatusType: ResolverTypeWrapper<ResponseOrderStatusType>;
  ResponseProduct: ResolverTypeWrapper<ResponseProduct>;
  ResponseRoles: ResolverTypeWrapper<ResponseRoles>;
  ResponseSalesStore: ResolverTypeWrapper<ResponseSalesStore>;
  ResponseScheduleStore: ResolverTypeWrapper<ResponseScheduleStore>;
  ResponseShoppingCart: ResolverTypeWrapper<ResponseShoppingCart>;
  ResponseUploadLogo: ResolverTypeWrapper<ResponseUploadLogo>;
  ReverseCashMovementInput: ReverseCashMovementInput;
  RewardsAchievement: ResolverTypeWrapper<RewardsAchievement>;
  RewardsAchievementState: RewardsAchievementState;
  RewardsBudget: ResolverTypeWrapper<RewardsBudget>;
  RewardsBudgetPeriod: RewardsBudgetPeriod;
  RewardsCampaign: ResolverTypeWrapper<RewardsCampaign>;
  RewardsCampaignGrant: ResolverTypeWrapper<RewardsCampaignGrant>;
  RewardsCampaignInput: RewardsCampaignInput;
  RewardsCampaignOperations: ResolverTypeWrapper<RewardsCampaignOperations>;
  RewardsCampaignStatus: RewardsCampaignStatus;
  RewardsCampaignTrigger: RewardsCampaignTrigger;
  RewardsCatalogItem: ResolverTypeWrapper<RewardsCatalogItem>;
  RewardsChallenge: ResolverTypeWrapper<RewardsChallenge>;
  RewardsChallengeProgress: ResolverTypeWrapper<RewardsChallengeProgress>;
  RewardsChallengeVersion: ResolverTypeWrapper<RewardsChallengeVersion>;
  RewardsCoinEntry: ResolverTypeWrapper<RewardsCoinEntry>;
  RewardsCoinGrant: ResolverTypeWrapper<RewardsCoinGrant>;
  RewardsDelivery: ResolverTypeWrapper<RewardsDelivery>;
  RewardsFeature: ResolverTypeWrapper<RewardsFeature>;
  RewardsFeatureAccessState: ResolverTypeWrapper<RewardsFeatureAccessState>;
  RewardsFeatureState: RewardsFeatureState;
  RewardsFulfillment: RewardsFulfillment;
  RewardsLevel: ResolverTypeWrapper<RewardsLevel>;
  RewardsLevelIcon: RewardsLevelIcon;
  RewardsLevelInput: RewardsLevelInput;
  RewardsLevelState: RewardsLevelState;
  RewardsLevelTransition: ResolverTypeWrapper<RewardsLevelTransition>;
  RewardsMerchantLevel: ResolverTypeWrapper<RewardsMerchantLevel>;
  RewardsMetricOption: ResolverTypeWrapper<RewardsMetricOption>;
  RewardsNotification: ResolverTypeWrapper<RewardsNotification>;
  RewardsProfile: ResolverTypeWrapper<RewardsProfile>;
  RewardsProgramDraft: ResolverTypeWrapper<RewardsProgramDraft>;
  RewardsProgramLevel: ResolverTypeWrapper<RewardsProgramLevel>;
  RewardsProgramPreview: ResolverTypeWrapper<RewardsProgramPreview>;
  RewardsRedemption: ResolverTypeWrapper<RewardsRedemption>;
  RewardsRedemptionOutcome: RewardsRedemptionOutcome;
  RewardsRedemptionStatus: RewardsRedemptionStatus;
  RewardsRuleSimulation: ResolverTypeWrapper<RewardsRuleSimulation>;
  RewardsSyncCredential: ResolverTypeWrapper<RewardsSyncCredential>;
  RewardsSyncInstallation: ResolverTypeWrapper<RewardsSyncInstallation>;
  RewardsSyncInstallationStatus: RewardsSyncInstallationStatus;
  RewardsSyncState: ResolverTypeWrapper<RewardsSyncState>;
  RewardsSyncStatus: RewardsSyncStatus;
  RewardsWalletAccess: ResolverTypeWrapper<RewardsWalletAccess>;
  RewardsXpEntry: ResolverTypeWrapper<RewardsXpEntry>;
  Road: ResolverTypeWrapper<Road>;
  Roles: ResolverTypeWrapper<Roles>;
  SaleAttendant: ResolverTypeWrapper<SaleAttendant>;
  SaleCalculatedExact: ResolverTypeWrapper<SaleCalculatedExact>;
  SaleCalculatedExtra: ResolverTypeWrapper<SaleCalculatedExtra>;
  SaleCalculatedLine: ResolverTypeWrapper<SaleCalculatedLine>;
  SaleCalculatedTotals: ResolverTypeWrapper<SaleCalculatedTotals>;
  SaleCancellationBlocker: ResolverTypeWrapper<SaleCancellationBlocker>;
  SaleCancellationBlockerCode: SaleCancellationBlockerCode;
  SaleCancellationCharges: ResolverTypeWrapper<SaleCancellationCharges>;
  SaleCancellationDisposition: SaleCancellationDisposition;
  SaleCancellationFollowUp: ResolverTypeWrapper<SaleCancellationFollowUp>;
  SaleCancellationLineDispositionInput: SaleCancellationLineDispositionInput;
  SaleCancellationRecoveryOutcome: SaleCancellationRecoveryOutcome;
  SaleCancellationRecoveryResult: ResolverTypeWrapper<SaleCancellationRecoveryResult>;
  SaleCancellationState: SaleCancellationState;
  SaleCancellationView: ResolverTypeWrapper<SaleCancellationView>;
  SaleCashRounding: ResolverTypeWrapper<SaleCashRounding>;
  SaleDelivery: ResolverTypeWrapper<SaleDelivery>;
  SaleFinancialExact: ResolverTypeWrapper<SaleFinancialExact>;
  SaleFinancialSettlement: ResolverTypeWrapper<SaleFinancialSettlement>;
  SaleFinancials: ResolverTypeWrapper<SaleFinancials>;
  SaleLineTax: ResolverTypeWrapper<SaleLineTax>;
  SalePaymentActorRole: SalePaymentActorRole;
  SalePaymentEvidence: ResolverTypeWrapper<SalePaymentEvidence>;
  SalePaymentInput: SalePaymentInput;
  SalePersistedAmounts: ResolverTypeWrapper<SalePersistedAmounts>;
  SaleRefundAccounting: ResolverTypeWrapper<SaleRefundAccounting>;
  SaleRefundAccountingLine: ResolverTypeWrapper<SaleRefundAccountingLine>;
  SaleRefundCashQuote: ResolverTypeWrapper<SaleRefundCashQuote>;
  SaleRefundCashQuoteInput: SaleRefundCashQuoteInput;
  SaleRefundDisposition: SaleRefundDisposition;
  SaleRefundItemView: ResolverTypeWrapper<SaleRefundItemView>;
  SaleRefundKardexAmount: ResolverTypeWrapper<SaleRefundKardexAmount>;
  SaleRefundKardexAudit: ResolverTypeWrapper<SaleRefundKardexAudit>;
  SaleRefundLineBlockReason: SaleRefundLineBlockReason;
  SaleRefundLineInput: SaleRefundLineInput;
  SaleRefundPreview: ResolverTypeWrapper<SaleRefundPreview>;
  SaleRefundPreviewLine: ResolverTypeWrapper<SaleRefundPreviewLine>;
  SaleRefundQuote: ResolverTypeWrapper<SaleRefundQuote>;
  SaleRefundQuoteInput: SaleRefundQuoteInput;
  SaleRefundRestockBlockReason: SaleRefundRestockBlockReason;
  SaleRefundScope: SaleRefundScope;
  SaleRefundStatus: SaleRefundStatus;
  SaleRefundStockExtra: ResolverTypeWrapper<SaleRefundStockExtra>;
  SaleRefundTaxPortion: ResolverTypeWrapper<SaleRefundTaxPortion>;
  SaleRefundView: ResolverTypeWrapper<SaleRefundView>;
  SaleSettlement: ResolverTypeWrapper<SaleSettlement>;
  SaleSettlementState: SaleSettlementState;
  SaleSummaryRow: ResolverTypeWrapper<SaleSummaryRow>;
  SaleTable: ResolverTypeWrapper<SaleTable>;
  SaleTaxExact: ResolverTypeWrapper<SaleTaxExact>;
  SaleTaxLine: ResolverTypeWrapper<SaleTaxLine>;
  SaleTaxTotals: ResolverTypeWrapper<SaleTaxTotals>;
  SaleTotalEffect: SaleTotalEffect;
  SaleTotalUnit: SaleTotalUnit;
  SalesAmountTodayResponse: ResolverTypeWrapper<SalesAmountTodayResponse>;
  SalesBoard: ResolverTypeWrapper<SalesBoard>;
  SalesBoardCount: ResolverTypeWrapper<SalesBoardCount>;
  SalesBoardPage: ResolverTypeWrapper<SalesBoardPage>;
  SalesBoardPageInput: SalesBoardPageInput;
  SalesBoardSort: SalesBoardSort;
  SalesIndicators: ResolverTypeWrapper<SalesIndicators>;
  SalesIndicatorsAsOf: SalesIndicatorsAsOf;
  SalesReconciliationReport: ResolverTypeWrapper<SalesReconciliationReport>;
  SaveOrderWorkflowInput: SaveOrderWorkflowInput;
  SaveOrderWorkflowPayload: ResolverTypeWrapper<SaveOrderWorkflowPayload>;
  SendSaleReceiptWhatsappResult: ResolverTypeWrapper<SendSaleReceiptWhatsappResult>;
  SetImageCategoryProductInput: SetImageCategoryProductInput;
  SetImageExtraProductInput: SetImageExtraProductInput;
  ShoppingCart: ResolverTypeWrapper<ShoppingCart>;
  StockMovementSummary: ResolverTypeWrapper<StockMovementSummary>;
  StockReconciliationRow: ResolverTypeWrapper<StockReconciliationRow>;
  StockUpdatedByIdPayload: ResolverTypeWrapper<StockUpdatedByIdPayload>;
  Store: ResolverTypeWrapper<Store>;
  StoreInfoInput: StoreInfoInput;
  StoreLegalProfileUpdateResponse: ResolverTypeWrapper<StoreLegalProfileUpdateResponse>;
  StoreLegalProfileView: ResolverTypeWrapper<StoreLegalProfileView>;
  StoreOrders: ResolverTypeWrapper<StoreOrders>;
  StoreSchedule: ResolverTypeWrapper<StoreSchedule>;
  StoreSetupDismissResponse: ResolverTypeWrapper<StoreSetupDismissResponse>;
  StoreSetupMissing: StoreSetupMissing;
  StoreSetupStatus: ResolverTypeWrapper<StoreSetupStatus>;
  StoreSetupStep: ResolverTypeWrapper<StoreSetupStep>;
  StoreSetupStepKey: StoreSetupStepKey;
  StoreTable: ResolverTypeWrapper<StoreTable>;
  StoreTableDraftInput: StoreTableDraftInput;
  StoreTablesResponse: ResolverTypeWrapper<StoreTablesResponse>;
  StoreTaxProfile: ResolverTypeWrapper<StoreTaxProfile>;
  StoreTaxProfileVersion: ResolverTypeWrapper<StoreTaxProfileVersion>;
  String: ResolverTypeWrapper<Scalars['String']['output']>;
  SubModule: ResolverTypeWrapper<SubModule>;
  SubModuleInput: SubModuleInput;
  SubModuleInputLineItem: SubModuleInputLineItem;
  SubmitCashCountInput: SubmitCashCountInput;
  Subscription: ResolverTypeWrapper<Record<PropertyKey, never>>;
  SupplierCreditNote: ResolverTypeWrapper<SupplierCreditNote>;
  SupplierCreditNoteInput: SupplierCreditNoteInput;
  SupplierCreditNoteLine: ResolverTypeWrapper<SupplierCreditNoteLine>;
  SupplierCreditNoteLineInput: SupplierCreditNoteLineInput;
  SupplierCreditNotePayload: ResolverTypeWrapper<SupplierCreditNotePayload>;
  SupplierCreditNotesPayload: ResolverTypeWrapper<SupplierCreditNotesPayload>;
  SupplierInvoice: ResolverTypeWrapper<SupplierInvoice>;
  SupplierInvoiceInput: SupplierInvoiceInput;
  SupplierInvoiceLine: ResolverTypeWrapper<SupplierInvoiceLine>;
  SupplierInvoiceLineInput: SupplierInvoiceLineInput;
  SupplierInvoicePayload: ResolverTypeWrapper<SupplierInvoicePayload>;
  SupplierInvoiceSummary: ResolverTypeWrapper<SupplierInvoiceSummary>;
  SupplierInvoiceSummaryPayload: ResolverTypeWrapper<SupplierInvoiceSummaryPayload>;
  SupplierInvoiceTaxPreview: ResolverTypeWrapper<SupplierInvoiceTaxPreview>;
  SupplierInvoiceTaxPreviewInput: SupplierInvoiceTaxPreviewInput;
  SupplierInvoiceTaxPreviewLine: ResolverTypeWrapper<SupplierInvoiceTaxPreviewLine>;
  SupplierInvoiceTaxPreviewLineInput: SupplierInvoiceTaxPreviewLineInput;
  SupplierInvoiceTaxPreviewPayload: ResolverTypeWrapper<SupplierInvoiceTaxPreviewPayload>;
  SupplierInvoicesPayload: ResolverTypeWrapper<SupplierInvoicesPayload>;
  SupplierPayable: ResolverTypeWrapper<SupplierPayable>;
  SupplierPayablesPayload: ResolverTypeWrapper<SupplierPayablesPayload>;
  SupplierPayablesSummary: ResolverTypeWrapper<SupplierPayablesSummary>;
  SupplierPayment: ResolverTypeWrapper<SupplierPayment>;
  SupplierPaymentApplication: ResolverTypeWrapper<SupplierPaymentApplication>;
  SupplierPaymentInput: SupplierPaymentInput;
  SupplierPaymentPayload: ResolverTypeWrapper<SupplierPaymentPayload>;
  SupplierPaymentsPayload: ResolverTypeWrapper<SupplierPaymentsPayload>;
  SupplierProduct: ResolverTypeWrapper<SupplierProduct>;
  SupplierProductCandidate: ResolverTypeWrapper<SupplierProductCandidate>;
  SupplierProductCandidatePage: ResolverTypeWrapper<SupplierProductCandidatePage>;
  SupplierProductCount: ResolverTypeWrapper<SupplierProductCount>;
  SupplierProductCountList: ResolverTypeWrapper<SupplierProductCountList>;
  SupplierProductInput: SupplierProductInput;
  SupplierProductList: ResolverTypeWrapper<SupplierProductList>;
  SupplierProductPayload: ResolverTypeWrapper<SupplierProductPayload>;
  SupplierProductSearchMode: SupplierProductSearchMode;
  TableAssignee: ResolverTypeWrapper<TableAssignee>;
  TableOperationalStatus: TableOperationalStatus;
  TableResponse: ResolverTypeWrapper<TableResponse>;
  TableSession: ResolverTypeWrapper<TableSession>;
  TableSessionExtra: ResolverTypeWrapper<TableSessionExtra>;
  TableSessionExtraInput: TableSessionExtraInput;
  TableSessionItem: ResolverTypeWrapper<TableSessionItem>;
  TableSessionItemInput: TableSessionItemInput;
  TableSessionResult: ResolverTypeWrapper<TableSessionResult>;
  TableSessionStatus: TableSessionStatus;
  TableSessionVersionInput: TableSessionVersionInput;
  TagsProduct: ResolverTypeWrapper<TagsProduct>;
  TaxActivityRow: ResolverTypeWrapper<TaxActivityRow>;
  TaxCategory: ResolverTypeWrapper<TaxCategory>;
  TaxCodeCount: ResolverTypeWrapper<TaxCodeCount>;
  TaxFamilyTotal: ResolverTypeWrapper<TaxFamilyTotal>;
  TaxProfileChangeInput: TaxProfileChangeInput;
  TaxProfileImpact: ResolverTypeWrapper<TaxProfileImpact>;
  TaxReconciliation: ResolverTypeWrapper<TaxReconciliation>;
  TaxReconciliationLine: ResolverTypeWrapper<TaxReconciliationLine>;
  TaxReport: ResolverTypeWrapper<TaxReport>;
  TaxReportRow: ResolverTypeWrapper<TaxReportRow>;
  TaxReportTotals: ResolverTypeWrapper<TaxReportTotals>;
  TaxUnclassifiedSummary: ResolverTypeWrapper<TaxUnclassifiedSummary>;
  ThirdParty: ResolverTypeWrapper<ThirdParty>;
  ThirdPartyInput: ThirdPartyInput;
  ThirdPartyPage: ResolverTypeWrapper<ThirdPartyPage>;
  ThirdPartyPayload: ResolverTypeWrapper<ThirdPartyPayload>;
  ThirdPartyProfilesPayload: ResolverTypeWrapper<ThirdPartyProfilesPayload>;
  ThirdPartyTaxFlagsInput: ThirdPartyTaxFlagsInput;
  ThirdPartyTaxProfile: ResolverTypeWrapper<ThirdPartyTaxProfile>;
  ThirdPartyTaxProfileInput: ThirdPartyTaxProfileInput;
  TotalSalesResult: ResolverTypeWrapper<TotalSalesResult>;
  TransferStoreOwnershipInput: TransferStoreOwnershipInput;
  TransferStoreOwnershipNewOwner: ResolverTypeWrapper<TransferStoreOwnershipNewOwner>;
  TransferStoreOwnershipResult: ResolverTypeWrapper<TransferStoreOwnershipResult>;
  TransferTableSessionInput: TransferTableSessionInput;
  TrialBalance: ResolverTypeWrapper<TrialBalance>;
  TrialBalanceRow: ResolverTypeWrapper<TrialBalanceRow>;
  TypeFeature: ResolverTypeWrapper<TypeFeature>;
  UnclassifiedProductsPage: ResolverTypeWrapper<UnclassifiedProductsPage>;
  UnlinkTableInput: UnlinkTableInput;
  UnprofitableProduct: ResolverTypeWrapper<UnprofitableProduct>;
  UnprofitableProducts: ResolverTypeWrapper<UnprofitableProducts>;
  UpdateAccountingMappingInput: UpdateAccountingMappingInput;
  UpdateDeliveryMethodInput: UpdateDeliveryMethodInput;
  UpdateModuleOrderInput: UpdateModuleOrderInput;
  UpdateModuleOrderPayload: ResolverTypeWrapper<UpdateModuleOrderPayload>;
  UpdateOrderStatusTypeInput: UpdateOrderStatusTypeInput;
  UpdatePaymentMethodInput: UpdatePaymentMethodInput;
  UpdateRoleInput: UpdateRoleInput;
  UpdateRoleResponse: ResolverTypeWrapper<UpdateRoleResponse>;
  UpdateTableSessionInput: UpdateTableSessionInput;
  Upload: ResolverTypeWrapper<Scalars['Upload']['output']>;
  UpsertConfigurationInput: UpsertConfigurationInput;
  User: ResolverTypeWrapper<User>;
  VerifyCancellationProviderSettlementInput: VerifyCancellationProviderSettlementInput;
  VoidTableSessionItemInput: VoidTableSessionItemInput;
  WeeklyStockChange: ResolverTypeWrapper<WeeklyStockChange>;
  WhatsappCampaignResult: ResolverTypeWrapper<WhatsappCampaignResult>;
  WhatsappContact: ResolverTypeWrapper<WhatsappContact>;
  WhatsappContactImportResult: ResolverTypeWrapper<WhatsappContactImportResult>;
  WhatsappContactsResult: ResolverTypeWrapper<WhatsappContactsResult>;
  WhatsappRecipient: ResolverTypeWrapper<WhatsappRecipient>;
  WhatsappRecipientSource: WhatsappRecipientSource;
  WhatsappRecipientsResult: ResolverTypeWrapper<WhatsappRecipientsResult>;
  WhatsappSendResult: ResolverTypeWrapper<WhatsappSendResult>;
  WhatsappSender: ResolverTypeWrapper<WhatsappSender>;
  WhatsappSessionScope: WhatsappSessionScope;
  WithdrawPendingSaleCancellationInput: WithdrawPendingSaleCancellationInput;
  catProducts: ResolverTypeWrapper<CatProducts>;
  catProductsWithProduct: ResolverTypeWrapper<CatProductsWithProduct>;
  contextError: ResolverTypeWrapper<ContextError>;
  customTotalAndCatProductsWithProduct: ResolverTypeWrapper<CustomTotalAndCatProductsWithProduct>;
  errors: ResolverTypeWrapper<Errors>;
  typeDiscount: TypeDiscount;
};

/** Mapping between all available schema types and the resolvers parents */
export type ResolversParentTypes = {
  AcceptInvitationResponse: AcceptInvitationResponse;
  AccessRole: AccessRole;
  AccountingAccount: AccountingAccount;
  AddOrderNotePayload: AddOrderNotePayload;
  AddTableSessionItemsInput: AddTableSessionItemsInput;
  AdjustInventoryStockInput: AdjustInventoryStockInput;
  AdjustInventoryStockResult: AdjustInventoryStockResult;
  AppConfiguration: AppConfiguration;
  ApproveCashCloseInput: ApproveCashCloseInput;
  Area: Area;
  AssignTableSessionInput: AssignTableSessionInput;
  AuthPayload: AuthPayload;
  AvailableProduct: AvailableProduct;
  Boolean: Scalars['Boolean']['output'];
  CancelSaleRefundInput: CancelSaleRefundInput;
  CancelTableSessionInput: CancelTableSessionInput;
  CancelUnpaidOrderInput: CancelUnpaidOrderInput;
  CashCountHistoryView: CashCountHistoryView;
  CashCountView: CashCountView;
  CashDenominationInput: CashDenominationInput;
  CashManagementContext: CashManagementContext;
  CashMovementGroup: CashMovementGroup;
  CashMovementView: CashMovementView;
  CashPaymentGroup: CashPaymentGroup;
  CashPaymentMethodView: CashPaymentMethodView;
  CashRegisterInput: CashRegisterInput;
  CashRegisterView: CashRegisterView;
  CashSchemaStatus: CashSchemaStatus;
  CashSessionPaymentPolicy: CashSessionPaymentPolicy;
  CashSessionReconciliation: CashSessionReconciliation;
  CashSessionView: CashSessionView;
  CashUnlinkedSale: CashUnlinkedSale;
  CashUnlinkedSales: CashUnlinkedSales;
  CatStore: CatStore;
  CatalogImage: CatalogImage;
  CatalogImagesResponse: CatalogImagesResponse;
  CategoryPaginationMeta: CategoryPaginationMeta;
  CategoryProductImage: CategoryProductImage;
  CategoryProductsPaginatedResult: CategoryProductsPaginatedResult;
  City: City;
  ClientMutationResponse: ClientMutationResponse;
  ClientStatusCounts: ClientStatusCounts;
  Clients: Clients;
  ConfigurationBulkItemInput: ConfigurationBulkItemInput;
  ConfigurationBulkMutationResponse: ConfigurationBulkMutationResponse;
  ConfigurationEvent: ConfigurationEvent;
  ConfigurationMutationResponse: ConfigurationMutationResponse;
  ConfigurationResetResponse: ConfigurationResetResponse;
  ConfirmExternalSaleCancellationInput: ConfirmExternalSaleCancellationInput;
  ConfirmExternalSaleRefundInput: ConfirmExternalSaleRefundInput;
  Country: Country;
  CreateDeliveryMethodInput: CreateDeliveryMethodInput;
  CreateFilterConfigInput: CreateFilterConfigInput;
  CreateGoalInput: CreateGoalInput;
  CreatePaymentMethodInput: CreatePaymentMethodInput;
  CreateRoleResponse: CreateRoleResponse;
  CreateUserInput: CreateUserInput;
  DashboardCategorySlice: DashboardCategorySlice;
  DashboardComponent: DashboardComponent;
  DashboardComponentInput: DashboardComponentInput;
  DashboardComponentUpdateInput: DashboardComponentUpdateInput;
  DashboardFilterInput: DashboardFilterInput;
  DashboardKpiMetric: DashboardKpiMetric;
  DashboardMetricCoverage: DashboardMetricCoverage;
  DashboardMetricDefinition: DashboardMetricDefinition;
  DashboardMetricTotal: DashboardMetricTotal;
  DashboardMetricValue: DashboardMetricValue;
  DashboardProfitability: DashboardProfitability;
  DashboardProfitabilityRow: DashboardProfitabilityRow;
  DashboardRange: DashboardRange;
  DashboardRecentOrder: DashboardRecentOrder;
  DashboardRecentOrdersPage: DashboardRecentOrdersPage;
  DashboardSalesByCategory: DashboardSalesByCategory;
  DashboardSalesTrend: DashboardSalesTrend;
  DashboardSummary: DashboardSummary;
  DashboardTopProduct: DashboardTopProduct;
  DashboardTrendPoint: DashboardTrendPoint;
  DateTime: Scalars['DateTime']['output'];
  DeleteStorePayload: DeleteStorePayload;
  DeletedProductOption: DeletedProductOption;
  DeliveryCashPayoutInput: DeliveryCashPayoutInput;
  DeliveryFinancialTerms: ResolversInterfaceTypes<ResolversParentTypes>['DeliveryFinancialTerms'];
  DeliveryMethod: DeliveryMethod;
  DeliveryQuote: DeliveryQuote;
  Department: Department;
  DevicePairingCode: DevicePairingCode;
  DevicePairingSettings: DevicePairingSettings;
  DeviceUser: DeviceUser;
  DeviceUserInput: DeviceUserInput;
  DeviceUserResponse: DeviceUserResponse;
  DirectPurchaseInput: DirectPurchaseInput;
  DirectPurchaseLineInput: DirectPurchaseLineInput;
  DisableProductInventoryInput: DisableProductInventoryInput;
  DisableProductInventoryResult: DisableProductInventoryResult;
  DiscountInput: DiscountInput;
  EconomicActivity: EconomicActivity;
  EditExtProductFoodOptionalInput: EditExtProductFoodOptionalInput;
  EditExtProductFoodSubOptionalInput: EditExtProductFoodSubOptionalInput;
  EmployeeAccessChallenge: EmployeeAccessChallenge;
  EmployeeAccessLock: EmployeeAccessLock;
  EmployeeAccessMethods: EmployeeAccessMethods;
  EmployeeAccessPreview: EmployeeAccessPreview;
  EmployeeAccessState: EmployeeAccessState;
  EmployeeAccessUser: EmployeeAccessUser;
  EmployeeActivityItem: EmployeeActivityItem;
  EmployeeActivityResponse: EmployeeActivityResponse;
  EmployeeCashSession: EmployeeCashSession;
  EmployeeCashSessionDetail: EmployeeCashSessionDetail;
  EmployeeCashSessionEvent: EmployeeCashSessionEvent;
  EmployeeCashSessionTotals: EmployeeCashSessionTotals;
  EmployeeCashSessionsPage: EmployeeCashSessionsPage;
  EmployeeInvitation: EmployeeInvitation;
  EmployeeMember: EmployeeMember;
  EmployeeMembersResponse: EmployeeMembersResponse;
  EmployeeRoleRef: EmployeeRoleRef;
  EmployeeRoleUpdate: EmployeeRoleUpdate;
  EmployeeSalesAnalytics: EmployeeSalesAnalytics;
  EmployeeSalesCount: EmployeeSalesCount;
  EmployeeSalesDay: EmployeeSalesDay;
  EmployeeSalesHour: EmployeeSalesHour;
  EmployeeSalesMoneyGroup: EmployeeSalesMoneyGroup;
  EmployeeSalesRefunds: EmployeeSalesRefunds;
  EmployeesAffected: EmployeesAffected;
  Expense: Expense;
  ExpenseCategoriesPayload: ExpenseCategoriesPayload;
  ExpenseCategory: ExpenseCategory;
  ExpenseCategoryTotal: ExpenseCategoryTotal;
  ExpenseInput: ExpenseInput;
  ExpenseLine: ExpenseLine;
  ExpenseLineInput: ExpenseLineInput;
  ExpensePage: ExpensePage;
  ExpensePagePayload: ExpensePagePayload;
  ExpensePayload: ExpensePayload;
  ExpensePayment: ExpensePayment;
  ExpensePaymentInput: ExpensePaymentInput;
  ExpenseSummary: ExpenseSummary;
  ExpenseSummaryPayload: ExpenseSummaryPayload;
  ExtProductFood: ExtProductFood;
  ExtProductFoodInput: ExtProductFoodInput;
  ExtProductFoodOptional: ExtProductFoodOptional;
  ExtProductFoodOptionalInput: ExtProductFoodOptionalInput;
  ExtProductFoodSubOptional: ExtProductFoodSubOptional;
  ExtProductFoodSubOptionalInput: ExtProductFoodSubOptionalInput;
  ExtraProductImage: ExtraProductImage;
  Feature: Feature;
  FilterConfig: FilterConfig;
  FilterGroup: FilterGroup;
  FilterGroupInput: FilterGroupInput;
  FilterTab: FilterTab;
  FilterTabInput: FilterTabInput;
  FilterValue: FilterValue;
  FilterValueInput: FilterValueInput;
  FinalizeCashCloseInput: FinalizeCashCloseInput;
  FinancialActivityItem: FinancialActivityItem;
  FindProductByBarcodeResult: FindProductByBarcodeResult;
  Float: Scalars['Float']['output'];
  FloorLayoutInput: FloorLayoutInput;
  FloorLayoutResult: FloorLayoutResult;
  FloorTable: FloorTable;
  GeneralLedger: GeneralLedger;
  GeneralLedgerMovement: GeneralLedgerMovement;
  GeneratedEmployeeAccess: GeneratedEmployeeAccess;
  GoalData: GoalData;
  GoodsReceipt: GoodsReceipt;
  GoodsReceiptInput: GoodsReceiptInput;
  GoodsReceiptLine: GoodsReceiptLine;
  GoodsReceiptLineInput: GoodsReceiptLineInput;
  GoodsReceiptMovement: GoodsReceiptMovement;
  GoodsReceiptMovementsPayload: GoodsReceiptMovementsPayload;
  GoodsReceiptPayload: GoodsReceiptPayload;
  GoodsReceiptsPayload: GoodsReceiptsPayload;
  GoodsReceiptsSummary: GoodsReceiptsSummary;
  GoodsReceiptsSummaryPayload: GoodsReceiptsSummaryPayload;
  GroupTable: GroupTable;
  IArea: IArea;
  IAvailableProduct: IAvailableProduct;
  IBanner: IBanner;
  ICatStore: ICatStore;
  ICategories: ICategories;
  ICity: ICity;
  IClients: IClients;
  ICountry: ICountry;
  ID: Scalars['ID']['output'];
  IDeleteCountries: IDeleteCountries;
  IDeleteProductFood: IDeleteProductFood;
  IDepartment: IDepartment;
  IEditCountries: IEditCountries;
  IEditDepartments: IEditDepartments;
  IEditMunicipalities: IEditMunicipalities;
  IFeature: IFeature;
  IFileImageProductFood: IFileImageProductFood;
  IID_SUB: Iid_Sub;
  IID_SUB_ITEMS: Iid_Sub_Items;
  ILineItemsExtraFinal: ILineItemsExtraFinal;
  ILineItemsIds: ILineItemsIds;
  IParamsPriority: IParamsPriority;
  IResponseData: IResponseData;
  IResponseMultipleTag: IResponseMultipleTag;
  IResponseTag: IResponseTag;
  IRole: IRole;
  IShoppingCart: IShoppingCart;
  IStore: IStore;
  IStoreLegal: IStoreLegal;
  IStoreLegalProfileUpdate: IStoreLegalProfileUpdate;
  ITag: ITag;
  ITstoreSchedule: ITstoreSchedule;
  ITypeFeature: ITypeFeature;
  InputCatProducts: InputCatProducts;
  InputExtProductFood: InputExtProductFood;
  InputExtProductFoodOptional: InputExtProductFoodOptional;
  InputExtProductFoodSubOptional: InputExtProductFoodSubOptional;
  InputManageStock: InputManageStock;
  InputProductFood: InputProductFood;
  InputRestockProduct: InputRestockProduct;
  Int: Scalars['Int']['output'];
  InventoryCommitment: InventoryCommitment;
  InventoryCommitmentHandler: InventoryCommitmentHandler;
  InventoryCommitmentLocation: InventoryCommitmentLocation;
  InventoryCommitmentLocationDetail: InventoryCommitmentLocationDetail;
  InventoryCommitmentLocator: InventoryCommitmentLocator;
  InventoryEntryContext: InventoryEntryContext;
  InventoryOpeningLineInput: InventoryOpeningLineInput;
  InventoryOpeningPayload: InventoryOpeningPayload;
  InventoryUnitInput: InventoryUnitInput;
  InventoryValuation: InventoryValuation;
  InventoryValuationsPayload: InventoryValuationsPayload;
  InvitationDelivery: InvitationDelivery;
  InvitationPreview: InvitationPreview;
  InviteEmployeeInput: InviteEmployeeInput;
  InviteEmployeeResponse: InviteEmployeeResponse;
  IsStoreSchedule: IsStoreSchedule;
  JSON: Scalars['JSON']['output'];
  JoinTablesInput: JoinTablesInput;
  JournalEntry: JournalEntry;
  JournalEntryLine: JournalEntryLine;
  LicenseCheckout: LicenseCheckout;
  LicenseCheckoutAttempt: LicenseCheckoutAttempt;
  LicensePlanPrice: LicensePlanPrice;
  LicenseStatus: LicenseStatus;
  LineItemsIdPro: LineItemsIdPro;
  MainComputer: MainComputer;
  ManageStockProduct: ManageStockProduct;
  ManagedUnit: ManagedUnit;
  ManagedUnitsPagination: ManagedUnitsPagination;
  Module: Module;
  ModuleInput: ModuleInput;
  ModuleInputLineItem: ModuleInputLineItem;
  Money: Scalars['Money']['output'];
  MoneyAlert: MoneyAlert;
  MoveOrderBoardInput: MoveOrderBoardInput;
  MoveTableSessionItemsInput: MoveTableSessionItemsInput;
  Municipality: Municipality;
  Mutation: Record<PropertyKey, never>;
  MyAccess: MyAccess;
  MyPendingInvitation: MyPendingInvitation;
  MyPendingInvitationsPage: MyPendingInvitationsPage;
  MyStore: MyStore;
  OpenCashSessionInput: OpenCashSessionInput;
  OpenTableSessionInput: OpenTableSessionInput;
  OperationPolicyView: OperationPolicyView;
  OrderBoardActor: OrderBoardActor;
  OrderBoardColumn: OrderBoardColumn;
  OrderBoardColumnSortPayload: OrderBoardColumnSortPayload;
  OrderBoardHistoryItem: OrderBoardHistoryItem;
  OrderBoardHistoryPage: OrderBoardHistoryPage;
  OrderBoardHistoryPayload: OrderBoardHistoryPayload;
  OrderBoardMovePayload: OrderBoardMovePayload;
  OrderBoardMoveResult: OrderBoardMoveResult;
  OrderNote: OrderNote;
  OrderNotesPayload: OrderNotesPayload;
  OrderPapu: OrderPapu;
  OrderStatusPriorityInput: OrderStatusPriorityInput;
  OrderStatusResponse: OrderStatusResponse;
  OrderStatusType: OrderStatusType;
  OrderStatusTypeInput: OrderStatusTypeInput;
  OrderTotals: OrderTotals;
  OrderWorkflow: OrderWorkflow;
  OrderWorkflowStatus: OrderWorkflowStatus;
  OrderWorkflowTransition: OrderWorkflowTransition;
  OrderWorkflowTransitionInput: OrderWorkflowTransitionInput;
  Pagination: Pagination;
  PairedDevice: PairedDevice;
  PairedDeviceUser: PairedDeviceUser;
  PasswordSetupLinkResponse: PasswordSetupLinkResponse;
  PaymentApplicationInput: PaymentApplicationInput;
  PaymentMethod: PaymentMethod;
  PendingReceiptLine: PendingReceiptLine;
  PendingReceiptLinesPayload: PendingReceiptLinesPayload;
  PendingSale: PendingSale;
  PendingSaleInput: PendingSaleInput;
  PendingSaleRefund: PendingSaleRefund;
  PendingSaleResult: PendingSaleResult;
  PermissionCatalog: PermissionCatalog;
  PermissionViewDefinition: PermissionViewDefinition;
  PreviousCashFloat: PreviousCashFloat;
  PrintReceiptSampleResponse: PrintReceiptSampleResponse;
  PrintSaleTicketResponse: PrintSaleTicketResponse;
  PrinterDevice: PrinterDevice;
  PrinterDeviceProfile: PrinterDeviceProfile;
  PrinterOverview: PrinterOverview;
  PrinterProfileInput: PrinterProfileInput;
  PrinterProfileProvenance: PrinterProfileProvenance;
  PrinterRoleAssignment: PrinterRoleAssignment;
  PrinterSettingsInput: PrinterSettingsInput;
  PrinterTestResult: PrinterTestResult;
  ProductDisableImpact: ProductDisableImpact;
  ProductDisableImpactUnit: ProductDisableImpactUnit;
  ProductFood: ProductFood;
  ProductFoodsResultAll: ProductFoodsResultAll;
  ProductImportBulkPatch: ProductImportBulkPatch;
  ProductImportDocument: ProductImportDocument;
  ProductImportDocumentInput: ProductImportDocumentInput;
  ProductImportFile: ProductImportFile;
  ProductImportIssue: ProductImportIssue;
  ProductImportJob: ProductImportJob;
  ProductImportJobPage: ProductImportJobPage;
  ProductImportJobPayload: ProductImportJobPayload;
  ProductImportMatch: ProductImportMatch;
  ProductImportNameCount: ProductImportNameCount;
  ProductImportProfit: ProductImportProfit;
  ProductImportProgress: ProductImportProgress;
  ProductImportReport: ProductImportReport;
  ProductImportRow: ProductImportRow;
  ProductImportRowFilter: ProductImportRowFilter;
  ProductImportRowInput: ProductImportRowInput;
  ProductImportRowPage: ProductImportRowPage;
  ProductImportRowPatch: ProductImportRowPatch;
  ProductImportSummary: ProductImportSummary;
  ProductImportTaxBucket: ProductImportTaxBucket;
  ProductInventorySummary: ProductInventorySummary;
  ProductMovement: ProductMovement;
  ProductProfitability: ProductProfitability;
  ProductProfitabilityHistory: ProductProfitabilityHistory;
  ProductProfitabilityPeriod: ProductProfitabilityPeriod;
  ProductProfitabilityReason: ProductProfitabilityReason;
  ProductProfitabilityRecommendation: ProductProfitabilityRecommendation;
  ProductProfitabilityReplacement: ProductProfitabilityReplacement;
  ProductProfitabilityTrendPoint: ProductProfitabilityTrendPoint;
  ProductProfitabilityUnit: ProductProfitabilityUnit;
  ProductSalesByMonth: ProductSalesByMonth;
  ProductSalesMonth: ProductSalesMonth;
  ProductStockMovement: ProductStockMovement;
  ProductStockMovementsMonth: ProductStockMovementsMonth;
  ProductTaxChange: ProductTaxChange;
  ProductTaxChangePage: ProductTaxChangePage;
  ProductTaxPreview: ProductTaxPreview;
  ProfitAndLoss: ProfitAndLoss;
  PurchaseOrder: PurchaseOrder;
  PurchaseOrderInput: PurchaseOrderInput;
  PurchaseOrderLine: PurchaseOrderLine;
  PurchaseOrderLineInput: PurchaseOrderLineInput;
  PurchaseOrderPage: PurchaseOrderPage;
  PurchaseOrderPayload: PurchaseOrderPayload;
  PurchaseOrderSummary: PurchaseOrderSummary;
  PurchaseOrderSummaryPayload: PurchaseOrderSummaryPayload;
  PurchaseResult: PurchaseResult;
  PurchaseReturnPayload: PurchaseReturnPayload;
  PurchaseTrendPayload: PurchaseTrendPayload;
  PurchaseTrendPoint: PurchaseTrendPoint;
  Query: Record<PropertyKey, never>;
  QuoteSaleDeliveryInput: QuoteSaleDeliveryInput;
  ReceiptPreviewLine: ReceiptPreviewLine;
  ReceiptTemplateDraft: ReceiptTemplateDraft;
  ReceiptTemplateSettings: ReceiptTemplateSettings;
  ReceiptTicketPreview: ReceiptTicketPreview;
  Recipe: Recipe;
  RecipeLine: RecipeLine;
  RecipeLineInput: RecipeLineInput;
  RecipePayload: RecipePayload;
  ReclassifyUnclassifiedChargesInput: ReclassifyUnclassifiedChargesInput;
  ReconciliationCalculated: ReconciliationCalculated;
  ReconciliationGroup: ReconciliationGroup;
  ReconciliationPaymentAudit: ReconciliationPaymentAudit;
  ReconciliationRecorded: ReconciliationRecorded;
  ReconciliationRow: ReconciliationRow;
  ReconciliationSettlement: ReconciliationSettlement;
  ReconciliationSummary: ReconciliationSummary;
  RecordCashMovementInput: RecordCashMovementInput;
  RecountCashCloseInput: RecountCashCloseInput;
  RecoverStuckSaleCancellationInput: RecoverStuckSaleCancellationInput;
  RedeemEmployeeAccessInput: RedeemEmployeeAccessInput;
  RedeemEmployeeAccessResponse: RedeemEmployeeAccessResponse;
  RefundCashOption: RefundCashOption;
  RefundSettlementAudit: RefundSettlementAudit;
  RefundSettlementLedger: RefundSettlementLedger;
  RefundSettlementSummary: RefundSettlementSummary;
  RegisterBannerResponse: RegisterBannerResponse;
  RegisterCancellationCreditNoteInput: RegisterCancellationCreditNoteInput;
  RegisterInventoryEntryInput: RegisterInventoryEntryInput;
  RegisterInventoryEntryResult: RegisterInventoryEntryResult;
  ReleaseAnomalousCommitmentsInput: ReleaseAnomalousCommitmentsInput;
  ReleaseAnomalousCommitmentsResult: ReleaseAnomalousCommitmentsResult;
  ReleasedAnomalyOrigin: ReleasedAnomalyOrigin;
  ReportCatalogCategory: ReportCatalogCategory;
  ReportCatalogResponse: ReportCatalogResponse;
  ReportDefinition: ReportDefinition;
  ReportDownloadResponse: ReportDownloadResponse;
  ReportErrorEntry: ReportErrorEntry;
  ReportExportInput: ReportExportInput;
  ReportFieldDefinition: ReportFieldDefinition;
  ReportFilterDefinition: ReportFilterDefinition;
  ReportFilterOption: ReportFilterOption;
  ReportJob: ReportJob;
  ReportJobListResponse: ReportJobListResponse;
  ReportJobResponse: ReportJobResponse;
  RequestCancellationManualReviewInput: RequestCancellationManualReviewInput;
  RequestFullSaleCancellationInput: RequestFullSaleCancellationInput;
  RequestSaleRefundInput: RequestSaleRefundInput;
  ResolvedConfiguration: ResolvedConfiguration;
  Response: Response;
  ResponseAllOrderStatusTypes: ResponseAllOrderStatusTypes;
  ResponseAllTags: ResponseAllTags;
  ResponseAvailableProduct: ResponseAvailableProduct;
  ResponseCategoryProduct: ResponseCategoryProduct;
  ResponseCategoryProductImage: ResponseCategoryProductImage;
  ResponseClient: ResponseClient;
  ResponseClients: ResponseClients;
  ResponseDashboardComponent: ResponseDashboardComponent;
  ResponseExtProduct: ResponseExtProduct;
  ResponseExtProductFoodSubOptional: ResponseExtProductFoodSubOptional;
  ResponseExtraProductImage: ResponseExtraProductImage;
  ResponseGoal: ResponseGoal;
  ResponseManageStock: ResponseManageStock;
  ResponseManagedUnitsInStock: ResponseManagedUnitsInStock;
  ResponseMessageImageProduct: ResponseMessageImageProduct;
  ResponseOrderStatusType: ResponseOrderStatusType;
  ResponseProduct: ResponseProduct;
  ResponseRoles: ResponseRoles;
  ResponseSalesStore: ResponseSalesStore;
  ResponseScheduleStore: ResponseScheduleStore;
  ResponseShoppingCart: ResponseShoppingCart;
  ResponseUploadLogo: ResponseUploadLogo;
  ReverseCashMovementInput: ReverseCashMovementInput;
  RewardsAchievement: RewardsAchievement;
  RewardsBudget: RewardsBudget;
  RewardsCampaign: RewardsCampaign;
  RewardsCampaignGrant: RewardsCampaignGrant;
  RewardsCampaignInput: RewardsCampaignInput;
  RewardsCampaignOperations: RewardsCampaignOperations;
  RewardsCatalogItem: RewardsCatalogItem;
  RewardsChallenge: RewardsChallenge;
  RewardsChallengeProgress: RewardsChallengeProgress;
  RewardsChallengeVersion: RewardsChallengeVersion;
  RewardsCoinEntry: RewardsCoinEntry;
  RewardsCoinGrant: RewardsCoinGrant;
  RewardsDelivery: RewardsDelivery;
  RewardsFeature: RewardsFeature;
  RewardsFeatureAccessState: RewardsFeatureAccessState;
  RewardsLevel: RewardsLevel;
  RewardsLevelInput: RewardsLevelInput;
  RewardsLevelTransition: RewardsLevelTransition;
  RewardsMerchantLevel: RewardsMerchantLevel;
  RewardsMetricOption: RewardsMetricOption;
  RewardsNotification: RewardsNotification;
  RewardsProfile: RewardsProfile;
  RewardsProgramDraft: RewardsProgramDraft;
  RewardsProgramLevel: RewardsProgramLevel;
  RewardsProgramPreview: RewardsProgramPreview;
  RewardsRedemption: RewardsRedemption;
  RewardsRuleSimulation: RewardsRuleSimulation;
  RewardsSyncCredential: RewardsSyncCredential;
  RewardsSyncInstallation: RewardsSyncInstallation;
  RewardsSyncState: RewardsSyncState;
  RewardsWalletAccess: RewardsWalletAccess;
  RewardsXpEntry: RewardsXpEntry;
  Road: Road;
  Roles: Roles;
  SaleAttendant: SaleAttendant;
  SaleCalculatedExact: SaleCalculatedExact;
  SaleCalculatedExtra: SaleCalculatedExtra;
  SaleCalculatedLine: SaleCalculatedLine;
  SaleCalculatedTotals: SaleCalculatedTotals;
  SaleCancellationBlocker: SaleCancellationBlocker;
  SaleCancellationCharges: SaleCancellationCharges;
  SaleCancellationFollowUp: SaleCancellationFollowUp;
  SaleCancellationLineDispositionInput: SaleCancellationLineDispositionInput;
  SaleCancellationRecoveryResult: SaleCancellationRecoveryResult;
  SaleCancellationView: SaleCancellationView;
  SaleCashRounding: SaleCashRounding;
  SaleDelivery: SaleDelivery;
  SaleFinancialExact: SaleFinancialExact;
  SaleFinancialSettlement: SaleFinancialSettlement;
  SaleFinancials: SaleFinancials;
  SaleLineTax: SaleLineTax;
  SalePaymentEvidence: SalePaymentEvidence;
  SalePaymentInput: SalePaymentInput;
  SalePersistedAmounts: SalePersistedAmounts;
  SaleRefundAccounting: SaleRefundAccounting;
  SaleRefundAccountingLine: SaleRefundAccountingLine;
  SaleRefundCashQuote: SaleRefundCashQuote;
  SaleRefundCashQuoteInput: SaleRefundCashQuoteInput;
  SaleRefundItemView: SaleRefundItemView;
  SaleRefundKardexAmount: SaleRefundKardexAmount;
  SaleRefundKardexAudit: SaleRefundKardexAudit;
  SaleRefundLineInput: SaleRefundLineInput;
  SaleRefundPreview: SaleRefundPreview;
  SaleRefundPreviewLine: SaleRefundPreviewLine;
  SaleRefundQuote: SaleRefundQuote;
  SaleRefundQuoteInput: SaleRefundQuoteInput;
  SaleRefundStockExtra: SaleRefundStockExtra;
  SaleRefundTaxPortion: SaleRefundTaxPortion;
  SaleRefundView: SaleRefundView;
  SaleSettlement: SaleSettlement;
  SaleSummaryRow: SaleSummaryRow;
  SaleTable: SaleTable;
  SaleTaxExact: SaleTaxExact;
  SaleTaxLine: SaleTaxLine;
  SaleTaxTotals: SaleTaxTotals;
  SalesAmountTodayResponse: SalesAmountTodayResponse;
  SalesBoard: SalesBoard;
  SalesBoardCount: SalesBoardCount;
  SalesBoardPage: SalesBoardPage;
  SalesBoardPageInput: SalesBoardPageInput;
  SalesIndicators: SalesIndicators;
  SalesReconciliationReport: SalesReconciliationReport;
  SaveOrderWorkflowInput: SaveOrderWorkflowInput;
  SaveOrderWorkflowPayload: SaveOrderWorkflowPayload;
  SendSaleReceiptWhatsappResult: SendSaleReceiptWhatsappResult;
  SetImageCategoryProductInput: SetImageCategoryProductInput;
  SetImageExtraProductInput: SetImageExtraProductInput;
  ShoppingCart: ShoppingCart;
  StockMovementSummary: StockMovementSummary;
  StockReconciliationRow: StockReconciliationRow;
  StockUpdatedByIdPayload: StockUpdatedByIdPayload;
  Store: Store;
  StoreInfoInput: StoreInfoInput;
  StoreLegalProfileUpdateResponse: StoreLegalProfileUpdateResponse;
  StoreLegalProfileView: StoreLegalProfileView;
  StoreOrders: StoreOrders;
  StoreSchedule: StoreSchedule;
  StoreSetupDismissResponse: StoreSetupDismissResponse;
  StoreSetupStatus: StoreSetupStatus;
  StoreSetupStep: StoreSetupStep;
  StoreTable: StoreTable;
  StoreTableDraftInput: StoreTableDraftInput;
  StoreTablesResponse: StoreTablesResponse;
  StoreTaxProfile: StoreTaxProfile;
  StoreTaxProfileVersion: StoreTaxProfileVersion;
  String: Scalars['String']['output'];
  SubModule: SubModule;
  SubModuleInput: SubModuleInput;
  SubModuleInputLineItem: SubModuleInputLineItem;
  SubmitCashCountInput: SubmitCashCountInput;
  Subscription: Record<PropertyKey, never>;
  SupplierCreditNote: SupplierCreditNote;
  SupplierCreditNoteInput: SupplierCreditNoteInput;
  SupplierCreditNoteLine: SupplierCreditNoteLine;
  SupplierCreditNoteLineInput: SupplierCreditNoteLineInput;
  SupplierCreditNotePayload: SupplierCreditNotePayload;
  SupplierCreditNotesPayload: SupplierCreditNotesPayload;
  SupplierInvoice: SupplierInvoice;
  SupplierInvoiceInput: SupplierInvoiceInput;
  SupplierInvoiceLine: SupplierInvoiceLine;
  SupplierInvoiceLineInput: SupplierInvoiceLineInput;
  SupplierInvoicePayload: SupplierInvoicePayload;
  SupplierInvoiceSummary: SupplierInvoiceSummary;
  SupplierInvoiceSummaryPayload: SupplierInvoiceSummaryPayload;
  SupplierInvoiceTaxPreview: SupplierInvoiceTaxPreview;
  SupplierInvoiceTaxPreviewInput: SupplierInvoiceTaxPreviewInput;
  SupplierInvoiceTaxPreviewLine: SupplierInvoiceTaxPreviewLine;
  SupplierInvoiceTaxPreviewLineInput: SupplierInvoiceTaxPreviewLineInput;
  SupplierInvoiceTaxPreviewPayload: SupplierInvoiceTaxPreviewPayload;
  SupplierInvoicesPayload: SupplierInvoicesPayload;
  SupplierPayable: SupplierPayable;
  SupplierPayablesPayload: SupplierPayablesPayload;
  SupplierPayablesSummary: SupplierPayablesSummary;
  SupplierPayment: SupplierPayment;
  SupplierPaymentApplication: SupplierPaymentApplication;
  SupplierPaymentInput: SupplierPaymentInput;
  SupplierPaymentPayload: SupplierPaymentPayload;
  SupplierPaymentsPayload: SupplierPaymentsPayload;
  SupplierProduct: SupplierProduct;
  SupplierProductCandidate: SupplierProductCandidate;
  SupplierProductCandidatePage: SupplierProductCandidatePage;
  SupplierProductCount: SupplierProductCount;
  SupplierProductCountList: SupplierProductCountList;
  SupplierProductInput: SupplierProductInput;
  SupplierProductList: SupplierProductList;
  SupplierProductPayload: SupplierProductPayload;
  TableAssignee: TableAssignee;
  TableResponse: TableResponse;
  TableSession: TableSession;
  TableSessionExtra: TableSessionExtra;
  TableSessionExtraInput: TableSessionExtraInput;
  TableSessionItem: TableSessionItem;
  TableSessionItemInput: TableSessionItemInput;
  TableSessionResult: TableSessionResult;
  TableSessionVersionInput: TableSessionVersionInput;
  TagsProduct: TagsProduct;
  TaxActivityRow: TaxActivityRow;
  TaxCategory: TaxCategory;
  TaxCodeCount: TaxCodeCount;
  TaxFamilyTotal: TaxFamilyTotal;
  TaxProfileChangeInput: TaxProfileChangeInput;
  TaxProfileImpact: TaxProfileImpact;
  TaxReconciliation: TaxReconciliation;
  TaxReconciliationLine: TaxReconciliationLine;
  TaxReport: TaxReport;
  TaxReportRow: TaxReportRow;
  TaxReportTotals: TaxReportTotals;
  TaxUnclassifiedSummary: TaxUnclassifiedSummary;
  ThirdParty: ThirdParty;
  ThirdPartyInput: ThirdPartyInput;
  ThirdPartyPage: ThirdPartyPage;
  ThirdPartyPayload: ThirdPartyPayload;
  ThirdPartyProfilesPayload: ThirdPartyProfilesPayload;
  ThirdPartyTaxFlagsInput: ThirdPartyTaxFlagsInput;
  ThirdPartyTaxProfile: ThirdPartyTaxProfile;
  ThirdPartyTaxProfileInput: ThirdPartyTaxProfileInput;
  TotalSalesResult: TotalSalesResult;
  TransferStoreOwnershipInput: TransferStoreOwnershipInput;
  TransferStoreOwnershipNewOwner: TransferStoreOwnershipNewOwner;
  TransferStoreOwnershipResult: TransferStoreOwnershipResult;
  TransferTableSessionInput: TransferTableSessionInput;
  TrialBalance: TrialBalance;
  TrialBalanceRow: TrialBalanceRow;
  TypeFeature: TypeFeature;
  UnclassifiedProductsPage: UnclassifiedProductsPage;
  UnlinkTableInput: UnlinkTableInput;
  UnprofitableProduct: UnprofitableProduct;
  UnprofitableProducts: UnprofitableProducts;
  UpdateAccountingMappingInput: UpdateAccountingMappingInput;
  UpdateDeliveryMethodInput: UpdateDeliveryMethodInput;
  UpdateModuleOrderInput: UpdateModuleOrderInput;
  UpdateModuleOrderPayload: UpdateModuleOrderPayload;
  UpdateOrderStatusTypeInput: UpdateOrderStatusTypeInput;
  UpdatePaymentMethodInput: UpdatePaymentMethodInput;
  UpdateRoleInput: UpdateRoleInput;
  UpdateRoleResponse: UpdateRoleResponse;
  UpdateTableSessionInput: UpdateTableSessionInput;
  Upload: Scalars['Upload']['output'];
  UpsertConfigurationInput: UpsertConfigurationInput;
  User: User;
  VerifyCancellationProviderSettlementInput: VerifyCancellationProviderSettlementInput;
  VoidTableSessionItemInput: VoidTableSessionItemInput;
  WeeklyStockChange: WeeklyStockChange;
  WhatsappCampaignResult: WhatsappCampaignResult;
  WhatsappContact: WhatsappContact;
  WhatsappContactImportResult: WhatsappContactImportResult;
  WhatsappContactsResult: WhatsappContactsResult;
  WhatsappRecipient: WhatsappRecipient;
  WhatsappRecipientsResult: WhatsappRecipientsResult;
  WhatsappSendResult: WhatsappSendResult;
  WhatsappSender: WhatsappSender;
  WithdrawPendingSaleCancellationInput: WithdrawPendingSaleCancellationInput;
  catProducts: CatProducts;
  catProductsWithProduct: CatProductsWithProduct;
  contextError: ContextError;
  customTotalAndCatProductsWithProduct: CustomTotalAndCatProductsWithProduct;
  errors: Errors;
};

export type AcceptInvitationResponseResolvers<ContextType = any, ParentType extends ResolversParentTypes['AcceptInvitationResponse'] = ResolversParentTypes['AcceptInvitationResponse']> = {
  email?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  idStore?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  storeName?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type AccessRoleResolvers<ContextType = any, ParentType extends ResolversParentTypes['AccessRole'] = ResolversParentTypes['AccessRole']> = {
  idRole?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  name?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type AccountingAccountResolvers<ContextType = any, ParentType extends ResolversParentTypes['AccountingAccount'] = ResolversParentTypes['AccountingAccount']> = {
  active?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  code?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  concepts?: Resolver<Array<ResolversTypes['String']>, ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  name?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  normalSide?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  systemKey?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  type?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type AddOrderNotePayloadResolvers<ContextType = any, ParentType extends ResolversParentTypes['AddOrderNotePayload'] = ResolversParentTypes['AddOrderNotePayload']> = {
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  note?: Resolver<Maybe<ResolversTypes['OrderNote']>, ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type AdjustInventoryStockResultResolvers<ContextType = any, ParentType extends ResolversParentTypes['AdjustInventoryStockResult'] = ResolversParentTypes['AdjustInventoryStockResult']> = {
  available?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  details?: Resolver<Maybe<ResolversTypes['JSON']>, ParentType, ContextType>;
  message?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  previous?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  reserved?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  shortage?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  stock?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  unitId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  unitType?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
};

export type AppConfigurationResolvers<ContextType = any, ParentType extends ResolversParentTypes['AppConfiguration'] = ResolversParentTypes['AppConfiguration']> = {
  componentName?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  createdAt?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  createdBy?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  description?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  key?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  scope?: Resolver<ResolversTypes['ConfigurationScope'], ParentType, ContextType>;
  updatedAt?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  updatedBy?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  value?: Resolver<Maybe<ResolversTypes['JSON']>, ParentType, ContextType>;
  version?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type AreaResolvers<ContextType = any, ParentType extends ResolversParentTypes['Area'] = ResolversParentTypes['Area']> = {
  aDatCre?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
  aDatMod?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
  aId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  aName?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  aState?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  pId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
};

export type AuthPayloadResolvers<ContextType = any, ParentType extends ResolversParentTypes['AuthPayload'] = ResolversParentTypes['AuthPayload']> = {
  admin?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  compensation?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  idStore?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  isVerifyEmail?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  newRefreshToken?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  refreshToken?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  storeUserId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  success?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
  token?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  user?: Resolver<Maybe<ResolversTypes['User']>, ParentType, ContextType>;
  userId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
};

export type AvailableProductResolvers<ContextType = any, ParentType extends ResolversParentTypes['AvailableProduct'] = ResolversParentTypes['AvailableProduct']> = {
  availableProductId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  createdAt?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
  dayAvailable?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  endDate?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  idStore?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  pId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  startDate?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  state?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  updatedAt?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
};

export type CashCountHistoryViewResolvers<ContextType = any, ParentType extends ResolversParentTypes['CashCountHistoryView'] = ResolversParentTypes['CashCountHistoryView']> = {
  attemptNumber?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  countedAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  countedBy?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  countedMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  expectedMinor?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  notes?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  phase?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  selected?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  superseded?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  varianceMinor?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
};

export type CashCountViewResolvers<ContextType = any, ParentType extends ResolversParentTypes['CashCountView'] = ResolversParentTypes['CashCountView']> = {
  asOfSequence?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  attemptNumber?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  countedAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  countedBy?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  countedMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  expectedMinor?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  phase?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  sessionId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  varianceMinor?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
};

export type CashManagementContextResolvers<ContextType = any, ParentType extends ResolversParentTypes['CashManagementContext'] = ResolversParentTypes['CashManagementContext']> = {
  actorId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  allowSelfApproval?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  canApprove?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  canAudit?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  canClose?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  canCollect?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  canManage?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  canMove?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  canOpen?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  canRead?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  enabled?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  isSuperAdmin?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  storeId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
};

export type CashMovementGroupResolvers<ContextType = any, ParentType extends ResolversParentTypes['CashMovementGroup'] = ResolversParentTypes['CashMovementGroup']> = {
  amountMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  type?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type CashMovementViewResolvers<ContextType = any, ParentType extends ResolversParentTypes['CashMovementView'] = ResolversParentTypes['CashMovementView']> = {
  accountingConcept?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  actorId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  amountMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  createdAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  direction?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  originalMovementId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  paymentId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  reason?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  reference?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  sequence?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  sessionId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  type?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type CashPaymentGroupResolvers<ContextType = any, ParentType extends ResolversParentTypes['CashPaymentGroup'] = ResolversParentTypes['CashPaymentGroup']> = {
  appliedMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  count?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  kind?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  settledMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type CashPaymentMethodViewResolvers<ContextType = any, ParentType extends ResolversParentTypes['CashPaymentMethodView'] = ResolversParentTypes['CashPaymentMethodView']> = {
  description?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  financialKind?: Resolver<ResolversTypes['FinancialPaymentKind'], ParentType, ContextType>;
  name?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  payId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  state?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type CashRegisterViewResolvers<ContextType = any, ParentType extends ResolversParentTypes['CashRegisterView'] = ResolversParentTypes['CashRegisterView']> = {
  active?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  availability?: Resolver<Maybe<ResolversTypes['CashRegisterAvailability']>, ParentType, ContextType>;
  blindCountRequired?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  closingToleranceMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  code?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  currency?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  defaultFloatMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  deviceId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  minimumFloatMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  name?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  policyVersion?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  revision?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type CashSchemaStatusResolvers<ContextType = any, ParentType extends ResolversParentTypes['CashSchemaStatus'] = ResolversParentTypes['CashSchemaStatus']> = {
  dialect?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  incompatibleColumns?: Resolver<Array<ResolversTypes['String']>, ParentType, ContextType>;
  missingColumns?: Resolver<Array<ResolversTypes['String']>, ParentType, ContextType>;
  missingConstraints?: Resolver<Array<ResolversTypes['String']>, ParentType, ContextType>;
  missingIndexes?: Resolver<Array<ResolversTypes['String']>, ParentType, ContextType>;
  missingTables?: Resolver<Array<ResolversTypes['String']>, ParentType, ContextType>;
  ready?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  schema?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type CashSessionPaymentPolicyResolvers<ContextType = any, ParentType extends ResolversParentTypes['CashSessionPaymentPolicy'] = ResolversParentTypes['CashSessionPaymentPolicy']> = {
  configured?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  methodIds?: Resolver<Array<ResolversTypes['ID']>, ParentType, ContextType>;
  sessionId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
};

export type CashSessionReconciliationResolvers<ContextType = any, ParentType extends ResolversParentTypes['CashSessionReconciliation'] = ResolversParentTypes['CashSessionReconciliation']> = {
  byPayment?: Resolver<Array<ResolversTypes['CashPaymentGroup']>, ParentType, ContextType>;
  byType?: Resolver<Array<ResolversTypes['CashMovementGroup']>, ParentType, ContextType>;
  confirmedPayments?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  counts?: Resolver<Array<ResolversTypes['CashCountView']>, ParentType, ContextType>;
  countsHistory?: Resolver<Array<ResolversTypes['CashCountHistoryView']>, ParentType, ContextType>;
  issues?: Resolver<Array<ResolversTypes['String']>, ParentType, ContextType>;
  movementCount?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  paymentPostingVerification?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  physicalRetainedMinor?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  projectionDriftMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  reconstructedMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  roundingMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  session?: Resolver<ResolversTypes['CashSessionView'], ParentType, ContextType>;
};

export type CashSessionViewResolvers<ContextType = any, ParentType extends ResolversParentTypes['CashSessionView'] = ResolversParentTypes['CashSessionView']> = {
  approvedBy?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  blindCountRequired?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  businessDate?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  closedAt?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  closedBy?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  closingCountId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  closingDestination?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  countAtCloseMinor?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  currency?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  expectedAtCountMinor?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  expectedBalanceMinor?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  movementSequence?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  openedAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  openedBy?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  openingMinor?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  openingSource?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  openingVarianceMinor?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  previousSessionId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  reason?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  registerId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  retainedMinor?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  roundingRule?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  roundingUnitMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  status?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  transferredMinor?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  varianceMinor?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  version?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type CashUnlinkedSaleResolvers<ContextType = any, ParentType extends ResolversParentTypes['CashUnlinkedSale'] = ResolversParentTypes['CashUnlinkedSale']> = {
  createdAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  financialKind?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  payableMinor?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  paymentName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  reference?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  saleId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
};

export type CashUnlinkedSalesResolvers<ContextType = any, ParentType extends ResolversParentTypes['CashUnlinkedSales'] = ResolversParentTypes['CashUnlinkedSales']> = {
  candidates?: Resolver<Array<ResolversTypes['CashUnlinkedSale']>, ParentType, ContextType>;
  count?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  from?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  knownPayableMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  sessionId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  to?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  unknownAmountCount?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type CatStoreResolvers<ContextType = any, ParentType extends ResolversParentTypes['CatStore'] = ResolversParentTypes['CatStore']> = {
  cName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  cPathImage?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  cState?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  catStore?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  createdAt?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
  csDescription?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  getAllStore?: Resolver<Maybe<Array<Maybe<ResolversTypes['Store']>>>, ParentType, ContextType>;
  idUser?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  updatedAt?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
};

export type CatalogImageResolvers<ContextType = any, ParentType extends ResolversParentTypes['CatalogImage'] = ResolversParentTypes['CatalogImage']> = {
  entityId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  entityType?: Resolver<ResolversTypes['CatalogImageEntity'], ParentType, ContextType>;
  fileName?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  imageId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  isCover?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  position?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type CatalogImagesResponseResolvers<ContextType = any, ParentType extends ResolversParentTypes['CatalogImagesResponse'] = ResolversParentTypes['CatalogImagesResponse']> = {
  createdImageIds?: Resolver<Array<Maybe<ResolversTypes['ID']>>, ParentType, ContextType>;
  data?: Resolver<Array<ResolversTypes['CatalogImage']>, ParentType, ContextType>;
  errors?: Resolver<Array<ResolversTypes['String']>, ParentType, ContextType>;
  message?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type CategoryPaginationMetaResolvers<ContextType = any, ParentType extends ResolversParentTypes['CategoryPaginationMeta'] = ResolversParentTypes['CategoryPaginationMeta']> = {
  currentPage?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  mode?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  pageSize?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  totalPages?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  totalRecords?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type CategoryProductImageResolvers<ContextType = any, ParentType extends ResolversParentTypes['CategoryProductImage'] = ResolversParentTypes['CategoryProductImage']> = {
  ProImage?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  carProId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
};

export type CategoryProductsPaginatedResultResolvers<ContextType = any, ParentType extends ResolversParentTypes['CategoryProductsPaginatedResult'] = ResolversParentTypes['CategoryProductsPaginatedResult']> = {
  data?: Resolver<Array<ResolversTypes['catProducts']>, ParentType, ContextType>;
  message?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  nextCursor?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  pagination?: Resolver<ResolversTypes['CategoryPaginationMeta'], ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type CityResolvers<ContextType = any, ParentType extends ResolversParentTypes['City'] = ResolversParentTypes['City']> = {
  cDatCre?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
  cDatMod?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
  cName?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  cState?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  ctId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  dId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
};

export type ClientMutationResponseResolvers<ContextType = any, ParentType extends ResolversParentTypes['ClientMutationResponse'] = ResolversParentTypes['ClientMutationResponse']> = {
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  data?: Resolver<Maybe<ResolversTypes['Clients']>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  success?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
};

export type ClientStatusCountsResolvers<ContextType = any, ParentType extends ResolversParentTypes['ClientStatusCounts'] = ResolversParentTypes['ClientStatusCounts']> = {
  active?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  inactive?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
};

export type ClientsResolvers<ContextType = any, ParentType extends ResolversParentTypes['Clients'] = ResolversParentTypes['Clients']> = {
  ClientAddress?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  ccClient?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  clState?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  cliId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  clientLastName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  clientName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  clientNumber?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  createAt?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
  default?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
  gender?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  idStore?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  idUser?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  updateAt?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
};

export type ConfigurationBulkMutationResponseResolvers<ContextType = any, ParentType extends ResolversParentTypes['ConfigurationBulkMutationResponse'] = ResolversParentTypes['ConfigurationBulkMutationResponse']> = {
  data?: Resolver<Array<ResolversTypes['AppConfiguration']>, ParentType, ContextType>;
  message?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type ConfigurationEventResolvers<ContextType = any, ParentType extends ResolversParentTypes['ConfigurationEvent'] = ResolversParentTypes['ConfigurationEvent']> = {
  actorId?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  componentName?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  configurationId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  correlationId?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  createdAt?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  eventType?: Resolver<ResolversTypes['ConfigurationEventType'], ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  key?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  newValue?: Resolver<Maybe<ResolversTypes['JSON']>, ParentType, ContextType>;
  previousValue?: Resolver<Maybe<ResolversTypes['JSON']>, ParentType, ContextType>;
  scope?: Resolver<ResolversTypes['ConfigurationScope'], ParentType, ContextType>;
  source?: Resolver<ResolversTypes['ConfigurationEventSource'], ParentType, ContextType>;
};

export type ConfigurationMutationResponseResolvers<ContextType = any, ParentType extends ResolversParentTypes['ConfigurationMutationResponse'] = ResolversParentTypes['ConfigurationMutationResponse']> = {
  data?: Resolver<Maybe<ResolversTypes['AppConfiguration']>, ParentType, ContextType>;
  message?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type ConfigurationResetResponseResolvers<ContextType = any, ParentType extends ResolversParentTypes['ConfigurationResetResponse'] = ResolversParentTypes['ConfigurationResetResponse']> = {
  message?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type CountryResolvers<ContextType = any, ParentType extends ResolversParentTypes['Country'] = ResolversParentTypes['Country']> = {
  cCalCod?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  cId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  cName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  cState?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  createdAt?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
  updatedAt?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
};

export type CreateRoleResponseResolvers<ContextType = any, ParentType extends ResolversParentTypes['CreateRoleResponse'] = ResolversParentTypes['CreateRoleResponse']> = {
  data?: Resolver<Maybe<ResolversTypes['Roles']>, ParentType, ContextType>;
  errors?: Resolver<Maybe<Array<Maybe<ResolversTypes['errors']>>>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  success?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
};

export type DashboardCategorySliceResolvers<ContextType = any, ParentType extends ResolversParentTypes['DashboardCategorySlice'] = ResolversParentTypes['DashboardCategorySlice']> = {
  categoryId?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  categoryName?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  percentage?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  revenue?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  units?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type DashboardComponentResolvers<ContextType = any, ParentType extends ResolversParentTypes['DashboardComponent'] = ResolversParentTypes['DashboardComponent']> = {
  coordinates?: Resolver<Maybe<ResolversTypes['JSON']>, ParentType, ContextType>;
  createAt?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  id?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  idStore?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  idUser?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  title?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  updateAt?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
};

export type DashboardKpiMetricResolvers<ContextType = any, ParentType extends ResolversParentTypes['DashboardKpiMetric'] = ResolversParentTypes['DashboardKpiMetric']> = {
  percentageChange?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  previousValue?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  trend?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  value?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
};

export type DashboardMetricCoverageResolvers<ContextType = any, ParentType extends ResolversParentTypes['DashboardMetricCoverage'] = ResolversParentTypes['DashboardMetricCoverage']> = {
  amountPct?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  soldUnits?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  unitsPct?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  unknownCostUnits?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type DashboardMetricDefinitionResolvers<ContextType = any, ParentType extends ResolversParentTypes['DashboardMetricDefinition'] = ResolversParentTypes['DashboardMetricDefinition']> = {
  additive?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  chart?: Resolver<ResolversTypes['DashboardChartKind'], ParentType, ContextType>;
  description?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  group?: Resolver<ResolversTypes['DashboardMetricGroup'], ParentType, ContextType>;
  id?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  label?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  negativeIsBad?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  unit?: Resolver<ResolversTypes['DashboardMetricUnit'], ParentType, ContextType>;
};

export type DashboardMetricTotalResolvers<ContextType = any, ParentType extends ResolversParentTypes['DashboardMetricTotal'] = ResolversParentTypes['DashboardMetricTotal']> = {
  changeAbs?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  changePct?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  id?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  previous?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  value?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
};

export type DashboardMetricValueResolvers<ContextType = any, ParentType extends ResolversParentTypes['DashboardMetricValue'] = ResolversParentTypes['DashboardMetricValue']> = {
  id?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  value?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
};

export type DashboardProfitabilityResolvers<ContextType = any, ParentType extends ResolversParentTypes['DashboardProfitability'] = ResolversParentTypes['DashboardProfitability']> = {
  coverage?: Resolver<Maybe<ResolversTypes['DashboardMetricCoverage']>, ParentType, ContextType>;
  notes?: Resolver<Array<ResolversTypes['String']>, ParentType, ContextType>;
  rows?: Resolver<Array<ResolversTypes['DashboardProfitabilityRow']>, ParentType, ContextType>;
  total?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type DashboardProfitabilityRowResolvers<ContextType = any, ParentType extends ResolversParentTypes['DashboardProfitabilityRow'] = ResolversParentTypes['DashboardProfitabilityRow']> = {
  belowCost?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  cost?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  dimension?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  id?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  marginPct?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  markupPct?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  name?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  profit?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  profitSharePct?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  revenueExTax?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  units?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  unknownCostUnits?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  verdict?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type DashboardRangeResolvers<ContextType = any, ParentType extends ResolversParentTypes['DashboardRange'] = ResolversParentTypes['DashboardRange']> = {
  endAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  startAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  timezone?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type DashboardRecentOrderResolvers<ContextType = any, ParentType extends ResolversParentTypes['DashboardRecentOrder'] = ResolversParentTypes['DashboardRecentOrder']> = {
  code?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  createdAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  discountAmount?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  discountType?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  extraItems?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  netTotal?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  orderId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  productSummary?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  statusState?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  total?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
};

export type DashboardRecentOrdersPageResolvers<ContextType = any, ParentType extends ResolversParentTypes['DashboardRecentOrdersPage'] = ResolversParentTypes['DashboardRecentOrdersPage']> = {
  hasMore?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  nextCursor?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  page?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  pageSize?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  rows?: Resolver<Array<ResolversTypes['DashboardRecentOrder']>, ParentType, ContextType>;
  total?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
};

export type DashboardSalesByCategoryResolvers<ContextType = any, ParentType extends ResolversParentTypes['DashboardSalesByCategory'] = ResolversParentTypes['DashboardSalesByCategory']> = {
  slices?: Resolver<Array<ResolversTypes['DashboardCategorySlice']>, ParentType, ContextType>;
  totalRevenue?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
};

export type DashboardSalesTrendResolvers<ContextType = any, ParentType extends ResolversParentTypes['DashboardSalesTrend'] = ResolversParentTypes['DashboardSalesTrend']> = {
  asOf?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  averageTicket?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  cancelledOrders?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  coverage?: Resolver<Maybe<ResolversTypes['DashboardMetricCoverage']>, ParentType, ContextType>;
  currentNetAverageTicket?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  fullyRefundedOrders?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  granularity?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  isPartial?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  metrics?: Resolver<Array<ResolversTypes['DashboardMetricTotal']>, ParentType, ContextType>;
  notes?: Resolver<Array<ResolversTypes['String']>, ParentType, ContextType>;
  partiallyRefundedOrders?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  pendingRefunds?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  points?: Resolver<Array<ResolversTypes['DashboardTrendPoint']>, ParentType, ContextType>;
  previousPoints?: Resolver<Array<ResolversTypes['DashboardTrendPoint']>, ParentType, ContextType>;
  previousRange?: Resolver<ResolversTypes['DashboardRange'], ParentType, ContextType>;
  range?: Resolver<ResolversTypes['DashboardRange'], ParentType, ContextType>;
  totalDelivery?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  totalDiscounts?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  totalGrossOrders?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  totalGrossRevenue?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  totalOrders?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  totalRefundCount?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  totalRefunds?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  totalRevenue?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  totalTaxes?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  totalTips?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  totalUnitsSold?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type DashboardSummaryResolvers<ContextType = any, ParentType extends ResolversParentTypes['DashboardSummary'] = ResolversParentTypes['DashboardSummary']> = {
  activeCustomers?: Resolver<ResolversTypes['DashboardKpiMetric'], ParentType, ContextType>;
  averageTicket?: Resolver<ResolversTypes['DashboardKpiMetric'], ParentType, ContextType>;
  currentNetAverageTicket?: Resolver<ResolversTypes['DashboardKpiMetric'], ParentType, ContextType>;
  fullyRefundedOrders?: Resolver<ResolversTypes['DashboardKpiMetric'], ParentType, ContextType>;
  grossOrders?: Resolver<ResolversTypes['DashboardKpiMetric'], ParentType, ContextType>;
  grossRevenue?: Resolver<ResolversTypes['DashboardKpiMetric'], ParentType, ContextType>;
  orders?: Resolver<ResolversTypes['DashboardKpiMetric'], ParentType, ContextType>;
  ordersSparkline?: Resolver<Array<ResolversTypes['Float']>, ParentType, ContextType>;
  products?: Resolver<ResolversTypes['DashboardKpiMetric'], ParentType, ContextType>;
  range?: Resolver<ResolversTypes['DashboardRange'], ParentType, ContextType>;
  refunds?: Resolver<ResolversTypes['DashboardKpiMetric'], ParentType, ContextType>;
  revenue?: Resolver<ResolversTypes['DashboardKpiMetric'], ParentType, ContextType>;
  revenueExcludingTax?: Resolver<ResolversTypes['DashboardKpiMetric'], ParentType, ContextType>;
  revenueSparkline?: Resolver<Array<ResolversTypes['Float']>, ParentType, ContextType>;
};

export type DashboardTopProductResolvers<ContextType = any, ParentType extends ResolversParentTypes['DashboardTopProduct'] = ResolversParentTypes['DashboardTopProduct']> = {
  idProduct?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  image?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  productName?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  revenue?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  unitsSold?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type DashboardTrendPointResolvers<ContextType = any, ParentType extends ResolversParentTypes['DashboardTrendPoint'] = ResolversParentTypes['DashboardTrendPoint']> = {
  averageTicket?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  bucket?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  delivery?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  discounts?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  grossRevenue?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  metrics?: Resolver<Array<ResolversTypes['DashboardMetricValue']>, ParentType, ContextType>;
  orders?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  refundCount?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  refunds?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  revenue?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  status?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  taxes?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  tips?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  unitsSold?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export interface DateTimeScalarConfig extends GraphQLScalarTypeConfig<ResolversTypes['DateTime'], any> {
  name: 'DateTime';
}

export type DeleteStorePayloadResolvers<ContextType = any, ParentType extends ResolversParentTypes['DeleteStorePayload'] = ResolversParentTypes['DeleteStorePayload']> = {
  idStore?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  storesDeleted?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  success?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
  usersDeleted?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
};

export type DeletedProductOptionResolvers<ContextType = any, ParentType extends ResolversParentTypes['DeletedProductOption'] = ResolversParentTypes['DeletedProductOption']> = {
  OptionalSubProName?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  exCode?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  groupId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  groupName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  groupState?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  opSubExPid?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  updatedAt?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
};

export type DeliveryFinancialTermsResolvers<ContextType = any, ParentType extends ResolversParentTypes['DeliveryFinancialTerms'] = ResolversParentTypes['DeliveryFinancialTerms']> = {
  __resolveType: TypeResolveFn<'DeliveryQuote' | 'SaleDelivery', ParentType, ContextType>;
};

export type DeliveryMethodResolvers<ContextType = any, ParentType extends ResolversParentTypes['DeliveryMethod'] = ResolversParentTypes['DeliveryMethod']> = {
  active?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  allowFeeOverride?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  beneficiary?: Resolver<ResolversTypes['DeliveryParty'], ParentType, ContextType>;
  code?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  collector?: Resolver<ResolversTypes['DeliveryParty'], ParentType, ContextType>;
  createdAt?: Resolver<ResolversTypes['DateTime'], ParentType, ContextType>;
  createdBy?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  defaultFee?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  defaultFeeMinor?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  idStore?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  mode?: Resolver<ResolversTypes['DeliveryMode'], ParentType, ContextType>;
  name?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  providerType?: Resolver<ResolversTypes['DeliveryProvider'], ParentType, ContextType>;
  revision?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  updatedAt?: Resolver<ResolversTypes['DateTime'], ParentType, ContextType>;
  updatedBy?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
};

export type DeliveryQuoteResolvers<ContextType = any, ParentType extends ResolversParentTypes['DeliveryQuote'] = ResolversParentTypes['DeliveryQuote']> = {
  beneficiary?: Resolver<ResolversTypes['DeliveryParty'], ParentType, ContextType>;
  collector?: Resolver<ResolversTypes['DeliveryParty'], ParentType, ContextType>;
  currency?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  customerFee?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  customerFeeMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  externalCharge?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  externalChargeMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  merchantCost?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  merchantCostMinor?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  merchantRevenue?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  merchantRevenueMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  methodCode?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  methodId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  methodName?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  methodRevision?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  mode?: Resolver<ResolversTypes['DeliveryMode'], ParentType, ContextType>;
  policyVersion?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  posCharge?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  posChargeMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  providerCost?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  providerCostMinor?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  providerName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  providerRef?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  providerType?: Resolver<ResolversTypes['DeliveryProvider'], ParentType, ContextType>;
  thirdPartyPayable?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  thirdPartyPayableMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  __isTypeOf?: IsTypeOfResolverFn<ParentType, ContextType>;
};

export type DepartmentResolvers<ContextType = any, ParentType extends ResolversParentTypes['Department'] = ResolversParentTypes['Department']> = {
  cId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  code_dId?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  dDatCre?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
  dDatMod?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
  dId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  dName?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  dState?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
};

export type DevicePairingCodeResolvers<ContextType = any, ParentType extends ResolversParentTypes['DevicePairingCode'] = ResolversParentTypes['DevicePairingCode']> = {
  code?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  expiresAt?: Resolver<ResolversTypes['DateTime'], ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  ttlSeconds?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type DevicePairingSettingsResolvers<ContextType = any, ParentType extends ResolversParentTypes['DevicePairingSettings'] = ResolversParentTypes['DevicePairingSettings']> = {
  currentPaired?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  isServer?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  requirePairing?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type DeviceUserResolvers<ContextType = any, ParentType extends ResolversParentTypes['DeviceUser'] = ResolversParentTypes['DeviceUser']> = {
  createdAt?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
  dId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  dState?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  deviceId?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  deviceName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  family?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  id?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  ip?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  isBot?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
  locationFormat?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  mine?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
  model?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  os?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  platform?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  shortName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  type?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  updatedAt?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
  userEmail?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  userId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  userName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  version?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
};

export type DeviceUserResponseResolvers<ContextType = any, ParentType extends ResolversParentTypes['DeviceUserResponse'] = ResolversParentTypes['DeviceUserResponse']> = {
  data?: Resolver<Maybe<ResolversTypes['DeviceUser']>, ParentType, ContextType>;
  errors?: Resolver<Maybe<Array<Maybe<ResolversTypes['errors']>>>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  success?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
};

export type DisableProductInventoryResultResolvers<ContextType = any, ParentType extends ResolversParentTypes['DisableProductInventoryResult'] = ResolversParentTypes['DisableProductInventoryResult']> = {
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  details?: Resolver<Maybe<ResolversTypes['JSON']>, ParentType, ContextType>;
  keptUnits?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  message?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  pId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  stateChanged?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  writtenOffUnits?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
};

export type EconomicActivityResolvers<ContextType = any, ParentType extends ResolversParentTypes['EconomicActivity'] = ResolversParentTypes['EconomicActivity']> = {
  eaCode?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  eaId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  eaName?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  eaSection?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  eaSectionName?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  eaState?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
};

export type EmployeeAccessChallengeResolvers<ContextType = any, ParentType extends ResolversParentTypes['EmployeeAccessChallenge'] = ResolversParentTypes['EmployeeAccessChallenge']> = {
  channel?: Resolver<ResolversTypes['EmployeeAccessChallengeChannel'], ParentType, ContextType>;
  claim?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  destination?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  expiresAt?: Resolver<ResolversTypes['DateTime'], ParentType, ContextType>;
};

export type EmployeeAccessLockResolvers<ContextType = any, ParentType extends ResolversParentTypes['EmployeeAccessLock'] = ResolversParentTypes['EmployeeAccessLock']> = {
  reason?: Resolver<ResolversTypes['EmployeeAccessLockReason'], ParentType, ContextType>;
  retryAt?: Resolver<ResolversTypes['DateTime'], ParentType, ContextType>;
};

export type EmployeeAccessMethodsResolvers<ContextType = any, ParentType extends ResolversParentTypes['EmployeeAccessMethods'] = ResolversParentTypes['EmployeeAccessMethods']> = {
  emailCode?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  password?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  session?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  whatsappCode?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type EmployeeAccessPreviewResolvers<ContextType = any, ParentType extends ResolversParentTypes['EmployeeAccessPreview'] = ResolversParentTypes['EmployeeAccessPreview']> = {
  claimed?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  devicePairingRequired?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  employeeName?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  expiresAt?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
  maskedEmail?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  maskedPhone?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  methods?: Resolver<ResolversTypes['EmployeeAccessMethods'], ParentType, ContextType>;
  roleName?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  sessionMatches?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  sessionMismatch?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  status?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  storeName?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type EmployeeAccessStateResolvers<ContextType = any, ParentType extends ResolversParentTypes['EmployeeAccessState'] = ResolversParentTypes['EmployeeAccessState']> = {
  claimed?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  codeId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  expiresAt?: Resolver<ResolversTypes['DateTime'], ParentType, ContextType>;
  redeemedAt?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
  revokedAt?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
  sessionActive?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  sessionExpiresAt?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
  status?: Resolver<ResolversTypes['EmployeeAccessStatus'], ParentType, ContextType>;
  ttlSeconds?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type EmployeeAccessUserResolvers<ContextType = any, ParentType extends ResolversParentTypes['EmployeeAccessUser'] = ResolversParentTypes['EmployeeAccessUser']> = {
  email?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  name?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type EmployeeActivityItemResolvers<ContextType = any, ParentType extends ResolversParentTypes['EmployeeActivityItem'] = ResolversParentTypes['EmployeeActivityItem']> = {
  actorEmail?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  actorName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  at?: Resolver<ResolversTypes['DateTime'], ParentType, ContextType>;
  details?: Resolver<Maybe<ResolversTypes['JSON']>, ParentType, ContextType>;
  eId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  employeeEmail?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  employeeName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  type?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type EmployeeActivityResponseResolvers<ContextType = any, ParentType extends ResolversParentTypes['EmployeeActivityResponse'] = ResolversParentTypes['EmployeeActivityResponse']> = {
  data?: Resolver<Array<ResolversTypes['EmployeeActivityItem']>, ParentType, ContextType>;
  total?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type EmployeeCashSessionResolvers<ContextType = any, ParentType extends ResolversParentTypes['EmployeeCashSession'] = ResolversParentTypes['EmployeeCashSession']> = {
  approvedByEmployee?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  businessDate?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  closedAt?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  closedByEmployee?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  openedAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  openedByEmployee?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  registerName?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  status?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type EmployeeCashSessionDetailResolvers<ContextType = any, ParentType extends ResolversParentTypes['EmployeeCashSessionDetail'] = ResolversParentTypes['EmployeeCashSessionDetail']> = {
  events?: Resolver<Array<ResolversTypes['EmployeeCashSessionEvent']>, ParentType, ContextType>;
  hasMore?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  products?: Resolver<Array<ResolversTypes['EmployeeSalesCount']>, ParentType, ContextType>;
  productsTruncated?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  session?: Resolver<ResolversTypes['EmployeeCashSession'], ParentType, ContextType>;
  summary?: Resolver<Maybe<ResolversTypes['EmployeeCashSessionTotals']>, ParentType, ContextType>;
  traceAvailable?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type EmployeeCashSessionEventResolvers<ContextType = any, ParentType extends ResolversParentTypes['EmployeeCashSessionEvent'] = ResolversParentTypes['EmployeeCashSessionEvent']> = {
  amountMinor?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  at?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  direction?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  kind?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  method?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  reason?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  reference?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  status?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
};

export type EmployeeCashSessionTotalsResolvers<ContextType = any, ParentType extends ResolversParentTypes['EmployeeCashSessionTotals'] = ResolversParentTypes['EmployeeCashSessionTotals']> = {
  collectedMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  count?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  merchandiseMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  refundedMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type EmployeeCashSessionsPageResolvers<ContextType = any, ParentType extends ResolversParentTypes['EmployeeCashSessionsPage'] = ResolversParentTypes['EmployeeCashSessionsPage']> = {
  hasMore?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  sessions?: Resolver<Array<ResolversTypes['EmployeeCashSession']>, ParentType, ContextType>;
};

export type EmployeeInvitationResolvers<ContextType = any, ParentType extends ResolversParentTypes['EmployeeInvitation'] = ResolversParentTypes['EmployeeInvitation']> = {
  acceptedAt?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
  channel?: Resolver<ResolversTypes['InvitationChannel'], ParentType, ContextType>;
  createdAt?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
  error?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  expiresAt?: Resolver<ResolversTypes['DateTime'], ParentType, ContextType>;
  idInvitation?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  recipient?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  senderType?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  sentAt?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
  status?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type EmployeeMemberResolvers<ContextType = any, ParentType extends ResolversParentTypes['EmployeeMember'] = ResolversParentTypes['EmployeeMember']> = {
  acceptedAt?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
  accessLocks?: Resolver<Array<ResolversTypes['EmployeeAccessLock']>, ParentType, ContextType>;
  createdAt?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
  eId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  email?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  isOwner?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  isSelf?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  lastInvitation?: Resolver<Maybe<ResolversTypes['EmployeeInvitation']>, ParentType, ContextType>;
  name?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  phone?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  role?: Resolver<Maybe<ResolversTypes['EmployeeRoleRef']>, ParentType, ContextType>;
  status?: Resolver<ResolversTypes['EmployeeStatus'], ParentType, ContextType>;
};

export type EmployeeMembersResponseResolvers<ContextType = any, ParentType extends ResolversParentTypes['EmployeeMembersResponse'] = ResolversParentTypes['EmployeeMembersResponse']> = {
  data?: Resolver<Array<ResolversTypes['EmployeeMember']>, ParentType, ContextType>;
  pagination?: Resolver<ResolversTypes['Pagination'], ParentType, ContextType>;
};

export type EmployeeRoleRefResolvers<ContextType = any, ParentType extends ResolversParentTypes['EmployeeRoleRef'] = ResolversParentTypes['EmployeeRoleRef']> = {
  idRole?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  name?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type EmployeeRoleUpdateResolvers<ContextType = any, ParentType extends ResolversParentTypes['EmployeeRoleUpdate'] = ResolversParentTypes['EmployeeRoleUpdate']> = {
  eId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  role?: Resolver<ResolversTypes['EmployeeRoleRef'], ParentType, ContextType>;
};

export type EmployeeSalesAnalyticsResolvers<ContextType = any, ParentType extends ResolversParentTypes['EmployeeSalesAnalytics'] = ResolversParentTypes['EmployeeSalesAnalytics']> = {
  available?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  averageMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  byDay?: Resolver<Array<ResolversTypes['EmployeeSalesDay']>, ParentType, ContextType>;
  byHour?: Resolver<Array<ResolversTypes['EmployeeSalesHour']>, ParentType, ContextType>;
  count?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  from?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  merchandiseMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  paymentMethods?: Resolver<Array<ResolversTypes['EmployeeSalesMoneyGroup']>, ParentType, ContextType>;
  products?: Resolver<Array<ResolversTypes['EmployeeSalesCount']>, ParentType, ContextType>;
  refunds?: Resolver<Maybe<ResolversTypes['EmployeeSalesRefunds']>, ParentType, ContextType>;
  timezone?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  to?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type EmployeeSalesCountResolvers<ContextType = any, ParentType extends ResolversParentTypes['EmployeeSalesCount'] = ResolversParentTypes['EmployeeSalesCount']> = {
  count?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  label?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type EmployeeSalesDayResolvers<ContextType = any, ParentType extends ResolversParentTypes['EmployeeSalesDay'] = ResolversParentTypes['EmployeeSalesDay']> = {
  amountMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  count?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  date?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type EmployeeSalesHourResolvers<ContextType = any, ParentType extends ResolversParentTypes['EmployeeSalesHour'] = ResolversParentTypes['EmployeeSalesHour']> = {
  count?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  hour?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type EmployeeSalesMoneyGroupResolvers<ContextType = any, ParentType extends ResolversParentTypes['EmployeeSalesMoneyGroup'] = ResolversParentTypes['EmployeeSalesMoneyGroup']> = {
  amountMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  count?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  label?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type EmployeeSalesRefundsResolvers<ContextType = any, ParentType extends ResolversParentTypes['EmployeeSalesRefunds'] = ResolversParentTypes['EmployeeSalesRefunds']> = {
  amountMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  count?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  reasons?: Resolver<Array<ResolversTypes['EmployeeSalesMoneyGroup']>, ParentType, ContextType>;
  sales?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type EmployeesAffectedResolvers<ContextType = any, ParentType extends ResolversParentTypes['EmployeesAffected'] = ResolversParentTypes['EmployeesAffected']> = {
  affectedCount?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type ExpenseResolvers<ContextType = any, ParentType extends ResolversParentTypes['Expense'] = ResolversParentTypes['Expense']> = {
  accountingDate?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  balance?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  deductible?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  docKind?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  docLabel?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  dueDate?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  issueDate?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  lines?: Resolver<Array<ResolversTypes['ExpenseLine']>, ParentType, ContextType>;
  nonRecoverable?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  notes?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  number?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  paid?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  paymentMode?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  payments?: Resolver<Array<ResolversTypes['ExpensePayment']>, ParentType, ContextType>;
  reference?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  status?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  subtotal?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  supplierName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  tax?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  thirdPartyId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  total?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  voidReason?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
};

export type ExpenseCategoriesPayloadResolvers<ContextType = any, ParentType extends ResolversParentTypes['ExpenseCategoriesPayload'] = ResolversParentTypes['ExpenseCategoriesPayload']> = {
  categories?: Resolver<Array<ResolversTypes['ExpenseCategory']>, ParentType, ContextType>;
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type ExpenseCategoryResolvers<ContextType = any, ParentType extends ResolversParentTypes['ExpenseCategory'] = ResolversParentTypes['ExpenseCategory']> = {
  description?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  key?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  label?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type ExpenseCategoryTotalResolvers<ContextType = any, ParentType extends ResolversParentTypes['ExpenseCategoryTotal'] = ResolversParentTypes['ExpenseCategoryTotal']> = {
  amount?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  categoryKey?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  categoryLabel?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  count?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type ExpenseLineResolvers<ContextType = any, ParentType extends ResolversParentTypes['ExpenseLine'] = ResolversParentTypes['ExpenseLine']> = {
  amount?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  categoryKey?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  categoryLabel?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  deductible?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  description?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  nonRecoverable?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  tax?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type ExpensePageResolvers<ContextType = any, ParentType extends ResolversParentTypes['ExpensePage'] = ResolversParentTypes['ExpensePage']> = {
  items?: Resolver<Array<ResolversTypes['Expense']>, ParentType, ContextType>;
  total?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type ExpensePagePayloadResolvers<ContextType = any, ParentType extends ResolversParentTypes['ExpensePagePayload'] = ResolversParentTypes['ExpensePagePayload']> = {
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  page?: Resolver<Maybe<ResolversTypes['ExpensePage']>, ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type ExpensePayloadResolvers<ContextType = any, ParentType extends ResolversParentTypes['ExpensePayload'] = ResolversParentTypes['ExpensePayload']> = {
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  expense?: Resolver<Maybe<ResolversTypes['Expense']>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type ExpensePaymentResolvers<ContextType = any, ParentType extends ResolversParentTypes['ExpensePayment'] = ResolversParentTypes['ExpensePayment']> = {
  accountingDate?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  amount?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  method?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  number?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  reference?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
};

export type ExpenseSummaryResolvers<ContextType = any, ParentType extends ResolversParentTypes['ExpenseSummary'] = ResolversParentTypes['ExpenseSummary']> = {
  byCategory?: Resolver<Array<ResolversTypes['ExpenseCategoryTotal']>, ParentType, ContextType>;
  count?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  from?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  to?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  total?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type ExpenseSummaryPayloadResolvers<ContextType = any, ParentType extends ResolversParentTypes['ExpenseSummaryPayload'] = ResolversParentTypes['ExpenseSummaryPayload']> = {
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  summary?: Resolver<Maybe<ResolversTypes['ExpenseSummary']>, ParentType, ContextType>;
};

export type ExtProductFoodResolvers<ContextType = any, ParentType extends ResolversParentTypes['ExtProductFood'] = ResolversParentTypes['ExtProductFood']> = {
  availableStock?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  catalogExtraId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  createdAt?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
  exPid?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  exState?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  extraImage?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  extraName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  extraPrice?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  manageStock?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
  newExtraPrice?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  pId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  previousStock?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  quantity?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  reservedStock?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  shortageStock?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  state?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  stock?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  updatedAt?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
};

export type ExtProductFoodOptionalResolvers<ContextType = any, ParentType extends ResolversParentTypes['ExtProductFoodOptional'] = ResolversParentTypes['ExtProductFoodOptional']> = {
  ExtProductFoodsSubOptionalAll?: Resolver<Maybe<Array<Maybe<ResolversTypes['ExtProductFoodSubOptional']>>>, ParentType, ContextType>;
  OptionalProName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  catalogOptionalId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  createdAt?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
  numbersOptionalMin?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  numbersOptionalOnly?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  opExPid?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  pId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  required?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  state?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  updatedAt?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
};

export type ExtProductFoodSubOptionalResolvers<ContextType = any, ParentType extends ResolversParentTypes['ExtProductFoodSubOptional'] = ResolversParentTypes['ExtProductFoodSubOptional']> = {
  OptionalSubProName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  catalogSubOptionalId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  check?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
  createdAt?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
  exCode?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  exCodeOptionExtra?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  idStore?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  opExPid?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  opSubExPid?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  pId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  state?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  updatedAt?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
};

export type ExtraProductImageResolvers<ContextType = any, ParentType extends ResolversParentTypes['ExtraProductImage'] = ResolversParentTypes['ExtraProductImage']> = {
  exPid?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  extraImage?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
};

export type FeatureResolvers<ContextType = any, ParentType extends ResolversParentTypes['Feature'] = ResolversParentTypes['Feature']> = {
  fId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  hpqrDatCre?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  hpqrDatMod?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  hpqrQuestion?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  hpqrState?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  thpId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  typeFeature?: Resolver<Maybe<ResolversTypes['TypeFeature']>, ParentType, ContextType>;
};

export type FilterConfigResolvers<ContextType = any, ParentType extends ResolversParentTypes['FilterConfig'] = ResolversParentTypes['FilterConfig']> = {
  active?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  createdAt?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
  filterTabs?: Resolver<Array<ResolversTypes['FilterTab']>, ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  idStore?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  priority?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  updatedAt?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
};

export type FilterGroupResolvers<ContextType = any, ParentType extends ResolversParentTypes['FilterGroup'] = ResolversParentTypes['FilterGroup']> = {
  description?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  displayType?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  icon?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  id?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  queryKey?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  selectionMode?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  source?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  values?: Resolver<Array<ResolversTypes['FilterValue']>, ParentType, ContextType>;
};

export type FilterTabResolvers<ContextType = any, ParentType extends ResolversParentTypes['FilterTab'] = ResolversParentTypes['FilterTab']> = {
  filterGroups?: Resolver<Array<ResolversTypes['FilterGroup']>, ParentType, ContextType>;
  id?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  name?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type FilterValueResolvers<ContextType = any, ParentType extends ResolversParentTypes['FilterValue'] = ResolversParentTypes['FilterValue']> = {
  description?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  icon?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  id?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  imageUrn?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  value?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
};

export type FinancialActivityItemResolvers<ContextType = any, ParentType extends ResolversParentTypes['FinancialActivityItem'] = ResolversParentTypes['FinancialActivityItem']> = {
  actorId?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  actorName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  amountMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  cancellation?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  kind?: Resolver<ResolversTypes['FinancialActivityKind'], ParentType, ContextType>;
  methodKind?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  methodName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  occurredAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  reason?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  saleReference?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  scope?: Resolver<Maybe<ResolversTypes['FinancialActivityScope']>, ParentType, ContextType>;
};

export type FindProductByBarcodeResultResolvers<ContextType = any, ParentType extends ResolversParentTypes['FindProductByBarcodeResult'] = ResolversParentTypes['FindProductByBarcodeResult']> = {
  barcode?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  data?: Resolver<Maybe<ResolversTypes['ProductFood']>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  status?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  success?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
};

export type FloorLayoutResultResolvers<ContextType = any, ParentType extends ResolversParentTypes['FloorLayoutResult'] = ResolversParentTypes['FloorLayoutResult']> = {
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  message?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  saved?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type FloorTableResolvers<ContextType = any, ParentType extends ResolversParentTypes['FloorTable'] = ResolversParentTypes['FloorTable']> = {
  layout?: Resolver<Maybe<ResolversTypes['JSON']>, ParentType, ContextType>;
  linkedTo?: Resolver<Maybe<ResolversTypes['GroupTable']>, ParentType, ContextType>;
  restricted?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  seats?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  section?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  session?: Resolver<Maybe<ResolversTypes['TableSession']>, ParentType, ContextType>;
  status?: Resolver<ResolversTypes['TableOperationalStatus'], ParentType, ContextType>;
  tableId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  tableName?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  tableState?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type GeneralLedgerResolvers<ContextType = any, ParentType extends ResolversParentTypes['GeneralLedger'] = ResolversParentTypes['GeneralLedger']> = {
  accountId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  alerts?: Resolver<Array<ResolversTypes['MoneyAlert']>, ParentType, ContextType>;
  closingBalance?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  code?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  from?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  movements?: Resolver<Array<ResolversTypes['GeneralLedgerMovement']>, ParentType, ContextType>;
  name?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  normalSide?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  openingBalance?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  to?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  totalMovements?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type GeneralLedgerMovementResolvers<ContextType = any, ParentType extends ResolversParentTypes['GeneralLedgerMovement'] = ResolversParentTypes['GeneralLedgerMovement']> = {
  accountingDate?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  balance?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  credit?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  debit?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  description?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  entryId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  number?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type GeneratedEmployeeAccessResolvers<ContextType = any, ParentType extends ResolversParentTypes['GeneratedEmployeeAccess'] = ResolversParentTypes['GeneratedEmployeeAccess']> = {
  claimed?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  codeId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  employeeName?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  expiresAt?: Resolver<ResolversTypes['DateTime'], ParentType, ContextType>;
  redeemedAt?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
  revokedAt?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
  roleName?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  sessionActive?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  sessionExpiresAt?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
  status?: Resolver<ResolversTypes['EmployeeAccessStatus'], ParentType, ContextType>;
  storeName?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  ttlSeconds?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  url?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type GoalDataResolvers<ContextType = any, ParentType extends ResolversParentTypes['GoalData'] = ResolversParentTypes['GoalData']> = {
  dailyGoal?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  idStore?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
};

export type GoodsReceiptResolvers<ContextType = any, ParentType extends ResolversParentTypes['GoodsReceipt'] = ResolversParentTypes['GoodsReceipt']> = {
  accountingDate?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  billingStatus?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  cost?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  createdBy?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  invoicedUnits?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  lines?: Resolver<Array<ResolversTypes['GoodsReceiptLine']>, ParentType, ContextType>;
  notes?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  number?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  pendingUnits?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  pendingValue?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  purchaseOrderId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  purchaseOrderNumber?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  receivedAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  returnedUnits?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  reverseReason?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  reversedAt?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  reversedBy?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  status?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  supplierName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  thirdPartyId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  units?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type GoodsReceiptLineResolvers<ContextType = any, ParentType extends ResolversParentTypes['GoodsReceiptLine'] = ResolversParentTypes['GoodsReceiptLine']> = {
  cost?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  expiresAt?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  lineNo?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  lotCode?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  pendingValue?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  purchaseOrderLineId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  qty?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  qtyInvoiced?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  qtyOrdered?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  qtyPending?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  qtyReturned?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  unitCost?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  unitId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  unitName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  unitType?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type GoodsReceiptMovementResolvers<ContextType = any, ParentType extends ResolversParentTypes['GoodsReceiptMovement'] = ResolversParentTypes['GoodsReceiptMovement']> = {
  createdAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  delta?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  kind?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  note?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  reference?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  unitCost?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  unitId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  unitName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  unitType?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  value?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
};

export type GoodsReceiptMovementsPayloadResolvers<ContextType = any, ParentType extends ResolversParentTypes['GoodsReceiptMovementsPayload'] = ResolversParentTypes['GoodsReceiptMovementsPayload']> = {
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  items?: Resolver<Array<ResolversTypes['GoodsReceiptMovement']>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type GoodsReceiptPayloadResolvers<ContextType = any, ParentType extends ResolversParentTypes['GoodsReceiptPayload'] = ResolversParentTypes['GoodsReceiptPayload']> = {
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  receipt?: Resolver<Maybe<ResolversTypes['GoodsReceipt']>, ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type GoodsReceiptsPayloadResolvers<ContextType = any, ParentType extends ResolversParentTypes['GoodsReceiptsPayload'] = ResolversParentTypes['GoodsReceiptsPayload']> = {
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  items?: Resolver<Array<ResolversTypes['GoodsReceipt']>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  total?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type GoodsReceiptsSummaryResolvers<ContextType = any, ParentType extends ResolversParentTypes['GoodsReceiptsSummary'] = ResolversParentTypes['GoodsReceiptsSummary']> = {
  pendingUnits?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  pendingValue?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  posted?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  receivedValue?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  reversed?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  total?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type GoodsReceiptsSummaryPayloadResolvers<ContextType = any, ParentType extends ResolversParentTypes['GoodsReceiptsSummaryPayload'] = ResolversParentTypes['GoodsReceiptsSummaryPayload']> = {
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  summary?: Resolver<Maybe<ResolversTypes['GoodsReceiptsSummary']>, ParentType, ContextType>;
};

export type GroupTableResolvers<ContextType = any, ParentType extends ResolversParentTypes['GroupTable'] = ResolversParentTypes['GroupTable']> = {
  tableId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  tableName?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type IResponseDataResolvers<ContextType = any, ParentType extends ResolversParentTypes['IResponseData'] = ResolversParentTypes['IResponseData']> = {
  ProImage?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  pId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
};

export type IResponseMultipleTagResolvers<ContextType = any, ParentType extends ResolversParentTypes['IResponseMultipleTag'] = ResolversParentTypes['IResponseMultipleTag']> = {
  data?: Resolver<Maybe<Array<Maybe<ResolversTypes['TagsProduct']>>>, ParentType, ContextType>;
  errors?: Resolver<Maybe<Array<Maybe<ResolversTypes['errors']>>>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  success?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
};

export type IResponseTagResolvers<ContextType = any, ParentType extends ResolversParentTypes['IResponseTag'] = ResolversParentTypes['IResponseTag']> = {
  data?: Resolver<Maybe<ResolversTypes['TagsProduct']>, ParentType, ContextType>;
  errors?: Resolver<Maybe<Array<Maybe<ResolversTypes['errors']>>>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  success?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
};

export type InventoryCommitmentResolvers<ContextType = any, ParentType extends ResolversParentTypes['InventoryCommitment'] = ResolversParentTypes['InventoryCommitment']> = {
  createdAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  createdBy?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  outstanding?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  quantity?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  reservationId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  sessionId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  tableId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  tableName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
};

export type InventoryCommitmentHandlerResolvers<ContextType = any, ParentType extends ResolversParentTypes['InventoryCommitmentHandler'] = ResolversParentTypes['InventoryCommitmentHandler']> = {
  name?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  userId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
};

export type InventoryCommitmentLocationResolvers<ContextType = any, ParentType extends ResolversParentTypes['InventoryCommitmentLocation'] = ResolversParentTypes['InventoryCommitmentLocation']> = {
  access?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  anomaly?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  detail?: Resolver<Maybe<ResolversTypes['InventoryCommitmentLocationDetail']>, ParentType, ContextType>;
  key?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  outstanding?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  reason?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  since?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  source?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type InventoryCommitmentLocationDetailResolvers<ContextType = any, ParentType extends ResolversParentTypes['InventoryCommitmentLocationDetail'] = ResolversParentTypes['InventoryCommitmentLocationDetail']> = {
  channel?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  createdAt?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
  customerName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  handlers?: Resolver<Array<ResolversTypes['InventoryCommitmentHandler']>, ParentType, ContextType>;
  reference?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  sessionId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  status?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  tableId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  tableName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  ticket?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  updatedAt?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
};

export type InventoryCommitmentLocatorResolvers<ContextType = any, ParentType extends ResolversParentTypes['InventoryCommitmentLocator'] = ResolversParentTypes['InventoryCommitmentLocator']> = {
  available?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  deniedOutstanding?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  entries?: Resolver<Array<ResolversTypes['InventoryCommitmentLocation']>, ParentType, ContextType>;
  inconsistent?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  managed?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  onHand?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  reserved?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  totalOutstanding?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  unitId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  unitType?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  viewerHasFullAccess?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  viewerIsSuperAdmin?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type InventoryEntryContextResolvers<ContextType = any, ParentType extends ResolversParentTypes['InventoryEntryContext'] = ResolversParentTypes['InventoryEntryContext']> = {
  averageCost?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  hasRecipe?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  lastOrigin?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  managed?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  stock?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  supplyType?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  uncostedUnits?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  unitId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  unitType?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type InventoryOpeningPayloadResolvers<ContextType = any, ParentType extends ResolversParentTypes['InventoryOpeningPayload'] = ResolversParentTypes['InventoryOpeningPayload']> = {
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  replayed?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  units?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  value?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
};

export type InventoryValuationResolvers<ContextType = any, ParentType extends ResolversParentTypes['InventoryValuation'] = ResolversParentTypes['InventoryValuation']> = {
  averageCost?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  costSource?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  opened?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  qtyOnHand?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  unitId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  unitType?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  value?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
};

export type InventoryValuationsPayloadResolvers<ContextType = any, ParentType extends ResolversParentTypes['InventoryValuationsPayload'] = ResolversParentTypes['InventoryValuationsPayload']> = {
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  items?: Resolver<Array<ResolversTypes['InventoryValuation']>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type InvitationDeliveryResolvers<ContextType = any, ParentType extends ResolversParentTypes['InvitationDelivery'] = ResolversParentTypes['InvitationDelivery']> = {
  channel?: Resolver<ResolversTypes['InvitationChannel'], ParentType, ContextType>;
  error?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  expiresAt?: Resolver<ResolversTypes['DateTime'], ParentType, ContextType>;
  inviteUrl?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  senderType?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  status?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type InvitationPreviewResolvers<ContextType = any, ParentType extends ResolversParentTypes['InvitationPreview'] = ResolversParentTypes['InvitationPreview']> = {
  accountExists?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  email?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  employeeName?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  expiresAt?: Resolver<ResolversTypes['DateTime'], ParentType, ContextType>;
  roleName?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  sessionMatches?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  status?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  storeName?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type InviteEmployeeResponseResolvers<ContextType = any, ParentType extends ResolversParentTypes['InviteEmployeeResponse'] = ResolversParentTypes['InviteEmployeeResponse']> = {
  delivery?: Resolver<ResolversTypes['InvitationDelivery'], ParentType, ContextType>;
  eId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  message?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export interface JsonScalarConfig extends GraphQLScalarTypeConfig<ResolversTypes['JSON'], any> {
  name: 'JSON';
}

export type JournalEntryResolvers<ContextType = any, ParentType extends ResolversParentTypes['JournalEntry'] = ResolversParentTypes['JournalEntry']> = {
  accountingDate?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  createdBy?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  currency?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  description?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  lines?: Resolver<Array<ResolversTypes['JournalEntryLine']>, ParentType, ContextType>;
  number?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  postedAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  reversalOf?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  reversedBy?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  sourceId?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  sourceType?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  status?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  totalCredit?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  totalDebit?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type JournalEntryLineResolvers<ContextType = any, ParentType extends ResolversParentTypes['JournalEntryLine'] = ResolversParentTypes['JournalEntryLine']> = {
  accountCode?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  accountId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  accountName?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  credit?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  debit?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  lineNo?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  memo?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  movementId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  paymentId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  saleId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  sessionId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
};

export type LicenseCheckoutResolvers<ContextType = any, ParentType extends ResolversParentTypes['LicenseCheckout'] = ResolversParentTypes['LicenseCheckout']> = {
  amountCents?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  attemptId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  currency?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  expiresAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  instructions?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  label?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  status?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  url?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
};

export type LicenseCheckoutAttemptResolvers<ContextType = any, ParentType extends ResolversParentTypes['LicenseCheckoutAttempt'] = ResolversParentTypes['LicenseCheckoutAttempt']> = {
  attemptId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  coverageEndsAt?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  licenseRenewed?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
  renewalError?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  status?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type LicensePlanPriceResolvers<ContextType = any, ParentType extends ResolversParentTypes['LicensePlanPrice'] = ResolversParentTypes['LicensePlanPrice']> = {
  amountCents?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  currency?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  features?: Resolver<Array<ResolversTypes['String']>, ParentType, ContextType>;
  frequency?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  intervalCount?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  intervalUnit?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  label?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  monthlyEquivalentCents?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  planCode?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  planName?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  priceId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  savingsCents?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
};

export type LicenseStatusResolvers<ContextType = any, ParentType extends ResolversParentTypes['LicenseStatus'] = ResolversParentTypes['LicenseStatus']> = {
  commercialAllowed?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  coverageEndsAt?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  enrolled?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  entitledUntil?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  lastError?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  licensing?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  mode?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  ownerEmail?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  planCode?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  salesBlocked?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  state?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  trialEndsAt?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
};

export type MainComputerResolvers<ContextType = any, ParentType extends ResolversParentTypes['MainComputer'] = ResolversParentTypes['MainComputer']> = {
  current?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  users?: Resolver<Array<ResolversTypes['PairedDeviceUser']>, ParentType, ContextType>;
};

export type ManageStockProductResolvers<ContextType = any, ParentType extends ResolversParentTypes['ManageStockProduct'] = ResolversParentTypes['ManageStockProduct']> = {
  manageStock?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
  pId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  previousStock?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  stock?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
};

export type ManagedUnitResolvers<ContextType = any, ParentType extends ResolversParentTypes['ManagedUnit'] = ResolversParentTypes['ManagedUnit']> = {
  active?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
  availableStock?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  id?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  image?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  kind?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  minStock?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  name?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  ownerId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  ownerName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  price?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  product?: Resolver<Maybe<ResolversTypes['ProductFood']>, ParentType, ContextType>;
  reservedStock?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  shortageStock?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  stock?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  stockStatus?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  updatedAt?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
};

export type ManagedUnitsPaginationResolvers<ContextType = any, ParentType extends ResolversParentTypes['ManagedUnitsPagination'] = ResolversParentTypes['ManagedUnitsPagination']> = {
  currentPage?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  totalPages?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  totalRecords?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
};

export type ModuleResolvers<ContextType = any, ParentType extends ResolversParentTypes['Module'] = ResolversParentTypes['Module']> = {
  mIcon?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  mId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  mName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  mPath?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  mPriority?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  subModules?: Resolver<Maybe<Array<Maybe<ResolversTypes['SubModule']>>>, ParentType, ContextType>;
  view?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
};

export interface MoneyScalarConfig extends GraphQLScalarTypeConfig<ResolversTypes['Money'], any> {
  name: 'Money';
}

export type MoneyAlertResolvers<ContextType = any, ParentType extends ResolversParentTypes['MoneyAlert'] = ResolversParentTypes['MoneyAlert']> = {
  accountCode?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  accountId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  balance?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  code?: Resolver<ResolversTypes['MoneyAlertCode'], ParentType, ContextType>;
  message?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type MunicipalityResolvers<ContextType = any, ParentType extends ResolversParentTypes['Municipality'] = ResolversParentTypes['Municipality']> = {
  code?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  department?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  name?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type MutationResolvers<ContextType = any, ParentType extends ResolversParentTypes['Mutation'] = ResolversParentTypes['Mutation']> = {
  DeleteExtFoodSubsOptional?: Resolver<Maybe<ResolversTypes['Response']>, ParentType, ContextType, Partial<MutationDeleteExtFoodSubsOptionalArgs>>;
  DeleteExtProductFoodsOptional?: Resolver<Maybe<ResolversTypes['Response']>, ParentType, ContextType, Partial<MutationDeleteExtProductFoodsOptionalArgs>>;
  EditTags?: Resolver<Maybe<ResolversTypes['TagsProduct']>, ParentType, ContextType, Partial<MutationEditTagsArgs>>;
  acceptEmployeeInvitation?: Resolver<ResolversTypes['AcceptInvitationResponse'], ParentType, ContextType, RequireFields<MutationAcceptEmployeeInvitationArgs, 'token'>>;
  acceptMyInvitation?: Resolver<ResolversTypes['AcceptInvitationResponse'], ParentType, ContextType, RequireFields<MutationAcceptMyInvitationArgs, 'eId' | 'idStore'>>;
  acknowledgeRewardsNotification?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType, RequireFields<MutationAcknowledgeRewardsNotificationArgs, 'id'>>;
  activateRewardsCampaign?: Resolver<ResolversTypes['RewardsCampaign'], ParentType, ContextType, RequireFields<MutationActivateRewardsCampaignArgs, 'id'>>;
  addCatalogImages?: Resolver<ResolversTypes['CatalogImagesResponse'], ParentType, ContextType, RequireFields<MutationAddCatalogImagesArgs, 'entityId' | 'entityType' | 'images'>>;
  addOrderNote?: Resolver<ResolversTypes['AddOrderNotePayload'], ParentType, ContextType, RequireFields<MutationAddOrderNoteArgs, 'body' | 'pCodeRef' | 'requestId'>>;
  addTableSessionItems?: Resolver<ResolversTypes['TableSessionResult'], ParentType, ContextType, RequireFields<MutationAddTableSessionItemsArgs, 'input'>>;
  adjustInventoryStock?: Resolver<ResolversTypes['AdjustInventoryStockResult'], ParentType, ContextType, RequireFields<MutationAdjustInventoryStockArgs, 'input'>>;
  appendProductImportRows?: Resolver<ResolversTypes['ProductImportJobPayload'], ParentType, ContextType, RequireFields<MutationAppendProductImportRowsArgs, 'jobId' | 'rows'>>;
  applySupplierAdvance?: Resolver<ResolversTypes['SupplierPaymentPayload'], ParentType, ContextType, RequireFields<MutationApplySupplierAdvanceArgs, 'applications' | 'paymentId'>>;
  approveCashClose?: Resolver<ResolversTypes['CashSessionView'], ParentType, ContextType, RequireFields<MutationApproveCashCloseArgs, 'input'>>;
  approvePurchaseOrder?: Resolver<ResolversTypes['PurchaseOrderPayload'], ParentType, ContextType, RequireFields<MutationApprovePurchaseOrderArgs, 'id'>>;
  approveRewardsCoinGrant?: Resolver<ResolversTypes['RewardsCoinGrant'], ParentType, ContextType, RequireFields<MutationApproveRewardsCoinGrantArgs, 'sourceId'>>;
  archiveCategoryProduct?: Resolver<ResolversTypes['ResponseCategoryProduct'], ParentType, ContextType, RequireFields<MutationArchiveCategoryProductArgs, 'carProId'>>;
  archiveThirdParty?: Resolver<ResolversTypes['ThirdPartyPayload'], ParentType, ContextType, RequireFields<MutationArchiveThirdPartyArgs, 'id'>>;
  assignPrinterRole?: Resolver<ResolversTypes['PrinterOverview'], ParentType, ContextType, RequireFields<MutationAssignPrinterRoleArgs, 'role'>>;
  assignTableSession?: Resolver<ResolversTypes['TableSessionResult'], ParentType, ContextType, RequireFields<MutationAssignTableSessionArgs, 'input'>>;
  beginCashClose?: Resolver<ResolversTypes['CashSessionView'], ParentType, ContextType, RequireFields<MutationBeginCashCloseArgs, 'sessionId' | 'version'>>;
  bulkUpdateProductImportRows?: Resolver<ResolversTypes['ProductImportJobPayload'], ParentType, ContextType, RequireFields<MutationBulkUpdateProductImportRowsArgs, 'jobId' | 'patch'>>;
  cancelProductImport?: Resolver<ResolversTypes['ProductImportJobPayload'], ParentType, ContextType, RequireFields<MutationCancelProductImportArgs, 'jobId'>>;
  cancelPurchaseOrder?: Resolver<ResolversTypes['PurchaseOrderPayload'], ParentType, ContextType, RequireFields<MutationCancelPurchaseOrderArgs, 'id' | 'reason'>>;
  cancelReportJob?: Resolver<ResolversTypes['ReportJobResponse'], ParentType, ContextType, RequireFields<MutationCancelReportJobArgs, 'jobId'>>;
  cancelSaleRefund?: Resolver<ResolversTypes['SaleRefundView'], ParentType, ContextType, RequireFields<MutationCancelSaleRefundArgs, 'input'>>;
  cancelScheduledTaxProfileVersion?: Resolver<ResolversTypes['StoreLegalProfileUpdateResponse'], ParentType, ContextType, RequireFields<MutationCancelScheduledTaxProfileVersionArgs, 'stpvId'>>;
  cancelTableSession?: Resolver<ResolversTypes['TableSessionResult'], ParentType, ContextType, RequireFields<MutationCancelTableSessionArgs, 'input'>>;
  cancelUnpaidSaleOrder?: Resolver<ResolversTypes['SaleCancellationView'], ParentType, ContextType, RequireFields<MutationCancelUnpaidSaleOrderArgs, 'input'>>;
  claimPendingSale?: Resolver<ResolversTypes['PendingSaleResult'], ParentType, ContextType, RequireFields<MutationClaimPendingSaleArgs, 'id'>>;
  clearPrinterQueue?: Resolver<ResolversTypes['PrinterOverview'], ParentType, ContextType, RequireFields<MutationClearPrinterQueueArgs, 'name'>>;
  closePurchaseOrder?: Resolver<ResolversTypes['PurchaseOrderPayload'], ParentType, ContextType, RequireFields<MutationClosePurchaseOrderArgs, 'id' | 'reason'>>;
  closeRewardsBudget?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType, RequireFields<MutationCloseRewardsBudgetArgs, 'id'>>;
  confirmExternalSaleCancellation?: Resolver<ResolversTypes['SaleCancellationView'], ParentType, ContextType, RequireFields<MutationConfirmExternalSaleCancellationArgs, 'input'>>;
  confirmExternalSaleRefund?: Resolver<ResolversTypes['SaleRefundView'], ParentType, ContextType, RequireFields<MutationConfirmExternalSaleRefundArgs, 'input'>>;
  confirmProductImport?: Resolver<ResolversTypes['ProductImportJobPayload'], ParentType, ContextType, RequireFields<MutationConfirmProductImportArgs, 'jobId'>>;
  createArea?: Resolver<Maybe<ResolversTypes['Area']>, ParentType, ContextType, RequireFields<MutationCreateAreaArgs, 'input'>>;
  createCity?: Resolver<Maybe<ResolversTypes['City']>, ParentType, ContextType, Partial<MutationCreateCityArgs>>;
  createClients?: Resolver<Maybe<ResolversTypes['ResponseClient']>, ParentType, ContextType, Partial<MutationCreateClientsArgs>>;
  createCountry?: Resolver<Maybe<ResolversTypes['Country']>, ParentType, ContextType, Partial<MutationCreateCountryArgs>>;
  createDashboardComponent?: Resolver<ResolversTypes['ResponseDashboardComponent'], ParentType, ContextType, RequireFields<MutationCreateDashboardComponentArgs, 'input'>>;
  createDeliveryMethod?: Resolver<ResolversTypes['DeliveryMethod'], ParentType, ContextType, RequireFields<MutationCreateDeliveryMethodArgs, 'input'>>;
  createDeliveryTime?: Resolver<Maybe<ResolversTypes['Response']>, ParentType, ContextType, RequireFields<MutationCreateDeliveryTimeArgs, 'minutes'>>;
  createDepartments?: Resolver<Maybe<ResolversTypes['Department']>, ParentType, ContextType, Partial<MutationCreateDepartmentsArgs>>;
  createDevicePairingCode?: Resolver<ResolversTypes['DevicePairingCode'], ParentType, ContextType>;
  createFeature?: Resolver<Maybe<ResolversTypes['Feature']>, ParentType, ContextType, Partial<MutationCreateFeatureArgs>>;
  createFeatureType?: Resolver<Maybe<ResolversTypes['TypeFeature']>, ParentType, ContextType, Partial<MutationCreateFeatureTypeArgs>>;
  createFilterConfig?: Resolver<ResolversTypes['FilterConfig'], ParentType, ContextType, RequireFields<MutationCreateFilterConfigArgs, 'input'>>;
  createModule?: Resolver<Maybe<ResolversTypes['Response']>, ParentType, ContextType, Partial<MutationCreateModuleArgs>>;
  createOrder?: Resolver<Maybe<ResolversTypes['OrderPapu']>, ParentType, ContextType, RequireFields<MutationCreateOrderArgs, 'id' | 'idStore' | 'pdpId' | 'totalProductsPrice' | 'unidProducts'>>;
  createOrderStatusType?: Resolver<ResolversTypes['ResponseOrderStatusType'], ParentType, ContextType, RequireFields<MutationCreateOrderStatusTypeArgs, 'data'>>;
  createPaymentMethod?: Resolver<ResolversTypes['PaymentMethod'], ParentType, ContextType, RequireFields<MutationCreatePaymentMethodArgs, 'input'>>;
  createProductImport?: Resolver<ResolversTypes['ProductImportJobPayload'], ParentType, ContextType, RequireFields<MutationCreateProductImportArgs, 'fileName' | 'idempotencyKey'>>;
  createPurchaseOrder?: Resolver<ResolversTypes['PurchaseOrderPayload'], ParentType, ContextType, RequireFields<MutationCreatePurchaseOrderArgs, 'idempotencyKey' | 'input'>>;
  createRewardsBudget?: Resolver<ResolversTypes['RewardsBudget'], ParentType, ContextType, RequireFields<MutationCreateRewardsBudgetArgs, 'capCoins' | 'idempotencyKey' | 'name' | 'period'>>;
  createRewardsCampaign?: Resolver<ResolversTypes['RewardsCampaign'], ParentType, ContextType, RequireFields<MutationCreateRewardsCampaignArgs, 'idempotencyKey' | 'input'>>;
  createRewardsCatalogItem?: Resolver<ResolversTypes['RewardsCatalogItem'], ParentType, ContextType, RequireFields<MutationCreateRewardsCatalogItemArgs, 'cost' | 'idempotencyKey' | 'name'>>;
  createRewardsChallenge?: Resolver<ResolversTypes['RewardsChallenge'], ParentType, ContextType, RequireFields<MutationCreateRewardsChallengeArgs, 'idempotencyKey' | 'name' | 'ruleJson'>>;
  createRewardsExternalCatalogItem?: Resolver<ResolversTypes['RewardsCatalogItem'], ParentType, ContextType, RequireFields<MutationCreateRewardsExternalCatalogItemArgs, 'cost' | 'idempotencyKey' | 'name' | 'providerSku'>>;
  createRoleMutation?: Resolver<ResolversTypes['CreateRoleResponse'], ParentType, ContextType, RequireFields<MutationCreateRoleMutationArgs, 'input'>>;
  createSubModule?: Resolver<Maybe<ResolversTypes['Response']>, ParentType, ContextType, Partial<MutationCreateSubModuleArgs>>;
  createThirdParty?: Resolver<ResolversTypes['ThirdPartyPayload'], ParentType, ContextType, RequireFields<MutationCreateThirdPartyArgs, 'input'>>;
  createUser?: Resolver<Maybe<ResolversTypes['User']>, ParentType, ContextType, RequireFields<MutationCreateUserArgs, 'input'>>;
  deactivateRewardsCatalogItem?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType, RequireFields<MutationDeactivateRewardsCatalogItemArgs, 'id'>>;
  deleteALogoStore?: Resolver<Maybe<ResolversTypes['ResponseUploadLogo']>, ParentType, ContextType, Partial<MutationDeleteALogoStoreArgs>>;
  deleteCatFinalOfProducts?: Resolver<Maybe<ResolversTypes['AuthPayload']>, ParentType, ContextType, Partial<MutationDeleteCatFinalOfProductsArgs>>;
  deleteCatOfProducts?: Resolver<Maybe<ResolversTypes['AuthPayload']>, ParentType, ContextType, RequireFields<MutationDeleteCatOfProductsArgs, 'idPc'>>;
  deleteClient?: Resolver<Maybe<ResolversTypes['ClientMutationResponse']>, ParentType, ContextType, RequireFields<MutationDeleteClientArgs, 'clState'>>;
  deleteCountries?: Resolver<Maybe<ResolversTypes['Country']>, ParentType, ContextType, RequireFields<MutationDeleteCountriesArgs, 'input'>>;
  deleteDashboardComponent?: Resolver<ResolversTypes['ResponseDashboardComponent'], ParentType, ContextType, RequireFields<MutationDeleteDashboardComponentArgs, 'id'>>;
  deleteExtraProduct?: Resolver<Maybe<ResolversTypes['Response']>, ParentType, ContextType, Partial<MutationDeleteExtraProductArgs>>;
  deleteModule?: Resolver<Maybe<ResolversTypes['Response']>, ParentType, ContextType, Partial<MutationDeleteModuleArgs>>;
  deleteOneBanner?: Resolver<ResolversTypes['RegisterBannerResponse'], ParentType, ContextType, Partial<MutationDeleteOneBannerArgs>>;
  deleteOneItem?: Resolver<Maybe<ResolversTypes['Response']>, ParentType, ContextType, Partial<MutationDeleteOneItemArgs>>;
  deleteOneModule?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType, Partial<MutationDeleteOneModuleArgs>>;
  deleteOneTag?: Resolver<Maybe<ResolversTypes['IResponseTag']>, ParentType, ContextType, Partial<MutationDeleteOneTagArgs>>;
  deleteOrderStatusType?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType, RequireFields<MutationDeleteOrderStatusTypeArgs, 'idStatus'>>;
  deletePaymentMethod?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType, RequireFields<MutationDeletePaymentMethodArgs, 'payId'>>;
  deletePendingSale?: Resolver<ResolversTypes['PendingSaleResult'], ParentType, ContextType, RequireFields<MutationDeletePendingSaleArgs, 'id'>>;
  deleteProductFoods?: Resolver<Maybe<ResolversTypes['ProductFood']>, ParentType, ContextType, Partial<MutationDeleteProductFoodsArgs>>;
  deleteStore?: Resolver<Maybe<ResolversTypes['DeleteStorePayload']>, ParentType, ContextType, Partial<MutationDeleteStoreArgs>>;
  deleteSubModule?: Resolver<Maybe<ResolversTypes['Response']>, ParentType, ContextType, Partial<MutationDeleteSubModuleArgs>>;
  desCategoryStore?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType, Partial<MutationDesCategoryStoreArgs>>;
  disableProductWithInventory?: Resolver<ResolversTypes['DisableProductInventoryResult'], ParentType, ContextType, RequireFields<MutationDisableProductWithInventoryArgs, 'input'>>;
  discardProductImport?: Resolver<ResolversTypes['ProductImportJobPayload'], ParentType, ContextType, RequireFields<MutationDiscardProductImportArgs, 'jobId'>>;
  disconnectWhatsappSession?: Resolver<ResolversTypes['WhatsappSender'], ParentType, ContextType, RequireFields<MutationDisconnectWhatsappSessionArgs, 'id'>>;
  dismissStoreSetup?: Resolver<ResolversTypes['StoreSetupDismissResponse'], ParentType, ContextType>;
  editAvailableProduct?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType, Partial<MutationEditAvailableProductArgs>>;
  editCountries?: Resolver<Maybe<ResolversTypes['Country']>, ParentType, ContextType, RequireFields<MutationEditCountriesArgs, 'input'>>;
  editDepartments?: Resolver<Maybe<ResolversTypes['Department']>, ParentType, ContextType, RequireFields<MutationEditDepartmentsArgs, 'input'>>;
  editExtFoodSubsOptional?: Resolver<Maybe<ResolversTypes['Response']>, ParentType, ContextType, Partial<MutationEditExtFoodSubsOptionalArgs>>;
  editExtProductFoodOptional?: Resolver<Maybe<ResolversTypes['ExtProductFoodOptional']>, ParentType, ContextType, RequireFields<MutationEditExtProductFoodOptionalArgs, 'input'>>;
  editExtProductFoods?: Resolver<Maybe<ResolversTypes['Response']>, ParentType, ContextType, RequireFields<MutationEditExtProductFoodsArgs, 'input'>>;
  editExtraProductFoods?: Resolver<Maybe<ResolversTypes['Response']>, ParentType, ContextType, Partial<MutationEditExtraProductFoodsArgs>>;
  editModule?: Resolver<Maybe<ResolversTypes['Module']>, ParentType, ContextType, Partial<MutationEditModuleArgs>>;
  editMunicipalities?: Resolver<Maybe<ResolversTypes['City']>, ParentType, ContextType, RequireFields<MutationEditMunicipalitiesArgs, 'input'>>;
  editOneCategoryProduct?: Resolver<Maybe<ResolversTypes['Response']>, ParentType, ContextType, RequireFields<MutationEditOneCategoryProductArgs, 'carProId' | 'pName'>>;
  editOneClient?: Resolver<Maybe<ResolversTypes['ClientMutationResponse']>, ParentType, ContextType, Partial<MutationEditOneClientArgs>>;
  editProductFoods?: Resolver<Maybe<ResolversTypes['Response']>, ParentType, ContextType, Partial<MutationEditProductFoodsArgs>>;
  endRewardsCampaign?: Resolver<ResolversTypes['RewardsCampaign'], ParentType, ContextType, RequireFields<MutationEndRewardsCampaignArgs, 'id'>>;
  finalizeCashClose?: Resolver<ResolversTypes['CashSessionView'], ParentType, ContextType, RequireFields<MutationFinalizeCashCloseArgs, 'input'>>;
  generateEmployeeAccess?: Resolver<ResolversTypes['GeneratedEmployeeAccess'], ParentType, ContextType, RequireFields<MutationGenerateEmployeeAccessArgs, 'eId'>>;
  importStoreWhatsappContacts?: Resolver<ResolversTypes['WhatsappContactImportResult'], ParentType, ContextType, RequireFields<MutationImportStoreWhatsappContactsArgs, 'phones'>>;
  inviteEmployee?: Resolver<ResolversTypes['InviteEmployeeResponse'], ParentType, ContextType, RequireFields<MutationInviteEmployeeArgs, 'input'>>;
  joinTables?: Resolver<ResolversTypes['TableSessionResult'], ParentType, ContextType, RequireFields<MutationJoinTablesArgs, 'input'>>;
  linkWhatsappSession?: Resolver<ResolversTypes['WhatsappSender'], ParentType, ContextType, RequireFields<MutationLinkWhatsappSessionArgs, 'scope'>>;
  loginUser?: Resolver<Maybe<ResolversTypes['AuthPayload']>, ParentType, ContextType, RequireFields<MutationLoginUserArgs, 'uEmail' | 'uPassword'>>;
  moveOrderBoardStatus?: Resolver<ResolversTypes['OrderBoardMovePayload'], ParentType, ContextType, RequireFields<MutationMoveOrderBoardStatusArgs, 'input'>>;
  moveTableSessionItems?: Resolver<ResolversTypes['TableSessionResult'], ParentType, ContextType, RequireFields<MutationMoveTableSessionItemsArgs, 'input'>>;
  newRegisterDeviceUser?: Resolver<Maybe<ResolversTypes['DeviceUserResponse']>, ParentType, ContextType, Partial<MutationNewRegisterDeviceUserArgs>>;
  newRegisterStore?: Resolver<Maybe<ResolversTypes['AuthPayload']>, ParentType, ContextType, Partial<MutationNewRegisterStoreArgs>>;
  openCashSession?: Resolver<ResolversTypes['CashSessionView'], ParentType, ContextType, RequireFields<MutationOpenCashSessionArgs, 'input'>>;
  openInventoryValuation?: Resolver<ResolversTypes['InventoryOpeningPayload'], ParentType, ContextType, RequireFields<MutationOpenInventoryValuationArgs, 'idempotencyKey' | 'lines'>>;
  openTableSession?: Resolver<ResolversTypes['TableSessionResult'], ParentType, ContextType, RequireFields<MutationOpenTableSessionArgs, 'input'>>;
  pauseRewardsCampaign?: Resolver<ResolversTypes['RewardsCampaign'], ParentType, ContextType, RequireFields<MutationPauseRewardsCampaignArgs, 'id'>>;
  payExpense?: Resolver<ResolversTypes['ExpensePayload'], ParentType, ContextType, RequireFields<MutationPayExpenseArgs, 'expenseId' | 'idempotencyKey' | 'input'>>;
  paySupplier?: Resolver<ResolversTypes['SupplierPaymentPayload'], ParentType, ContextType, RequireFields<MutationPaySupplierArgs, 'idempotencyKey' | 'input'>>;
  printReceiptSample?: Resolver<ResolversTypes['PrintReceiptSampleResponse'], ParentType, ContextType, RequireFields<MutationPrintReceiptSampleArgs, 'printer'>>;
  printSaleTicket?: Resolver<ResolversTypes['PrintSaleTicketResponse'], ParentType, ContextType, RequireFields<MutationPrintSaleTicketArgs, 'saleId'>>;
  printTableBill?: Resolver<ResolversTypes['PrintSaleTicketResponse'], ParentType, ContextType, RequireFields<MutationPrintTableBillArgs, 'sessionId'>>;
  printTableOrder?: Resolver<ResolversTypes['PrintSaleTicketResponse'], ParentType, ContextType, RequireFields<MutationPrintTableOrderArgs, 'orderNumber' | 'sessionId'>>;
  printTestTicket?: Resolver<ResolversTypes['PrinterTestResult'], ParentType, ContextType, RequireFields<MutationPrintTestTicketArgs, 'name'>>;
  publishRewardsChallenge?: Resolver<ResolversTypes['RewardsChallengeVersion'], ParentType, ContextType, RequireFields<MutationPublishRewardsChallengeArgs, 'expectedRevision' | 'id' | 'idempotencyKey'>>;
  publishRewardsLevels?: Resolver<ResolversTypes['Int'], ParentType, ContextType, RequireFields<MutationPublishRewardsLevelsArgs, 'expectedVersion' | 'idempotencyKey' | 'levels'>>;
  publishRewardsProgram?: Resolver<ResolversTypes['Int'], ParentType, ContextType, RequireFields<MutationPublishRewardsProgramArgs, 'definitionJson' | 'expectedVersion' | 'idempotencyKey'>>;
  reactivateEmployees?: Resolver<ResolversTypes['EmployeesAffected'], ParentType, ContextType, RequireFields<MutationReactivateEmployeesArgs, 'eIds'>>;
  receiveGoods?: Resolver<ResolversTypes['GoodsReceiptPayload'], ParentType, ContextType, RequireFields<MutationReceiveGoodsArgs, 'idempotencyKey' | 'input'>>;
  reclassifyUnclassifiedCharges?: Resolver<ResolversTypes['JournalEntry'], ParentType, ContextType, RequireFields<MutationReclassifyUnclassifiedChargesArgs, 'input'>>;
  reconcileRewardsChallenge?: Resolver<ResolversTypes['RewardsChallengeProgress'], ParentType, ContextType, RequireFields<MutationReconcileRewardsChallengeArgs, 'id' | 'month'>>;
  reconnectWhatsappSession?: Resolver<ResolversTypes['WhatsappSender'], ParentType, ContextType, RequireFields<MutationReconnectWhatsappSessionArgs, 'id'>>;
  recordCashMovement?: Resolver<ResolversTypes['CashMovementView'], ParentType, ContextType, RequireFields<MutationRecordCashMovementArgs, 'input'>>;
  recordDeliveryCashPayout?: Resolver<ResolversTypes['CashMovementView'], ParentType, ContextType, RequireFields<MutationRecordDeliveryCashPayoutArgs, 'input'>>;
  recountCashClose?: Resolver<ResolversTypes['CashCountView'], ParentType, ContextType, RequireFields<MutationRecountCashCloseArgs, 'input'>>;
  recoverStuckSaleCancellation?: Resolver<ResolversTypes['SaleCancellationRecoveryResult'], ParentType, ContextType, RequireFields<MutationRecoverStuckSaleCancellationArgs, 'input'>>;
  redeemEmployeeAccess?: Resolver<ResolversTypes['RedeemEmployeeAccessResponse'], ParentType, ContextType, RequireFields<MutationRedeemEmployeeAccessArgs, 'input'>>;
  redeemRewardsCatalogItem?: Resolver<ResolversTypes['RewardsRedemption'], ParentType, ContextType, RequireFields<MutationRedeemRewardsCatalogItemArgs, 'idempotencyKey' | 'rewardId'>>;
  refreshLicense?: Resolver<ResolversTypes['LicenseStatus'], ParentType, ContextType>;
  refreshPrinters?: Resolver<ResolversTypes['PrinterOverview'], ParentType, ContextType>;
  refreshRewardsProgress?: Resolver<ResolversTypes['RewardsProfile'], ParentType, ContextType>;
  registerAvailableProduct?: Resolver<Maybe<ResolversTypes['ResponseAvailableProduct']>, ParentType, ContextType, Partial<MutationRegisterAvailableProductArgs>>;
  registerBanner?: Resolver<ResolversTypes['RegisterBannerResponse'], ParentType, ContextType, Partial<MutationRegisterBannerArgs>>;
  registerCancellationCreditNote?: Resolver<ResolversTypes['SaleCancellationView'], ParentType, ContextType, RequireFields<MutationRegisterCancellationCreditNoteArgs, 'input'>>;
  registerCategoryStore?: Resolver<Maybe<ResolversTypes['CatStore']>, ParentType, ContextType, Partial<MutationRegisterCategoryStoreArgs>>;
  registerDirectPurchase?: Resolver<ResolversTypes['SupplierInvoicePayload'], ParentType, ContextType, RequireFields<MutationRegisterDirectPurchaseArgs, 'idempotencyKey' | 'input'>>;
  registerExpense?: Resolver<ResolversTypes['ExpensePayload'], ParentType, ContextType, RequireFields<MutationRegisterExpenseArgs, 'idempotencyKey' | 'input'>>;
  registerInventoryEntry?: Resolver<ResolversTypes['RegisterInventoryEntryResult'], ParentType, ContextType, RequireFields<MutationRegisterInventoryEntryArgs, 'input'>>;
  registerLogo?: Resolver<Maybe<ResolversTypes['ResponseUploadLogo']>, ParentType, ContextType, Partial<MutationRegisterLogoArgs>>;
  registerModule?: Resolver<Maybe<ResolversTypes['Module']>, ParentType, ContextType, Partial<MutationRegisterModuleArgs>>;
  registerMultipleTags?: Resolver<Maybe<ResolversTypes['IResponseMultipleTag']>, ParentType, ContextType, RequireFields<MutationRegisterMultipleTagsArgs, 'input'>>;
  registerRewardsSyncInstallation?: Resolver<ResolversTypes['RewardsSyncCredential'], ParentType, ContextType, RequireFields<MutationRegisterRewardsSyncInstallationArgs, 'label'>>;
  registerSalesStore?: Resolver<Maybe<ResolversTypes['ResponseSalesStore']>, ParentType, ContextType, Partial<MutationRegisterSalesStoreArgs>>;
  registerShoppingCart?: Resolver<Maybe<ResolversTypes['ResponseShoppingCart']>, ParentType, ContextType, Partial<MutationRegisterShoppingCartArgs>>;
  registerSupplierCreditNote?: Resolver<ResolversTypes['SupplierCreditNotePayload'], ParentType, ContextType, RequireFields<MutationRegisterSupplierCreditNoteArgs, 'idempotencyKey' | 'input'>>;
  registerSupplierInvoice?: Resolver<ResolversTypes['SupplierInvoicePayload'], ParentType, ContextType, RequireFields<MutationRegisterSupplierInvoiceArgs, 'idempotencyKey' | 'input'>>;
  registerTag?: Resolver<Maybe<ResolversTypes['IResponseTag']>, ParentType, ContextType, Partial<MutationRegisterTagArgs>>;
  registerTagName?: Resolver<Maybe<ResolversTypes['IResponseTag']>, ParentType, ContextType, Partial<MutationRegisterTagNameArgs>>;
  registerTagToProduct?: Resolver<Maybe<ResolversTypes['ResponseProduct']>, ParentType, ContextType, RequireFields<MutationRegisterTagToProductArgs, 'pId' | 'tgId'>>;
  registerUser?: Resolver<Maybe<ResolversTypes['AuthPayload']>, ParentType, ContextType, RequireFields<MutationRegisterUserArgs, 'email' | 'name' | 'password'>>;
  releaseAnomalousCommitments?: Resolver<ResolversTypes['ReleaseAnomalousCommitmentsResult'], ParentType, ContextType, RequireFields<MutationReleaseAnomalousCommitmentsArgs, 'input'>>;
  removeCatalogImage?: Resolver<ResolversTypes['CatalogImagesResponse'], ParentType, ContextType, RequireFields<MutationRemoveCatalogImageArgs, 'entityId' | 'entityType' | 'imageId'>>;
  removeEmployees?: Resolver<ResolversTypes['EmployeesAffected'], ParentType, ContextType, RequireFields<MutationRemoveEmployeesArgs, 'eIds'>>;
  removeImageCategoryProduct?: Resolver<ResolversTypes['ResponseCategoryProduct'], ParentType, ContextType, RequireFields<MutationRemoveImageCategoryProductArgs, 'carProId'>>;
  removeImageExtraProduct?: Resolver<ResolversTypes['ResponseExtraProductImage'], ParentType, ContextType, RequireFields<MutationRemoveImageExtraProductArgs, 'exPid'>>;
  removePrinter?: Resolver<ResolversTypes['PrinterOverview'], ParentType, ContextType, RequireFields<MutationRemovePrinterArgs, 'name'>>;
  removeProductRecipe?: Resolver<ResolversTypes['RecipePayload'], ParentType, ContextType, RequireFields<MutationRemoveProductRecipeArgs, 'productId'>>;
  removeRoles?: Resolver<ResolversTypes['UpdateRoleResponse'], ParentType, ContextType, RequireFields<MutationRemoveRolesArgs, 'roleIds'>>;
  removeSupplierProduct?: Resolver<ResolversTypes['PurchaseResult'], ParentType, ContextType, RequireFields<MutationRemoveSupplierProductArgs, 'id'>>;
  renamePairedDevice?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType, RequireFields<MutationRenamePairedDeviceArgs, 'id' | 'name'>>;
  reopenTableSession?: Resolver<ResolversTypes['TableSessionResult'], ParentType, ContextType, RequireFields<MutationReopenTableSessionArgs, 'input'>>;
  reorderCatalogImages?: Resolver<ResolversTypes['CatalogImagesResponse'], ParentType, ContextType, RequireFields<MutationReorderCatalogImagesArgs, 'entityId' | 'entityType' | 'imageIds'>>;
  repriceTableSession?: Resolver<ResolversTypes['TableSessionResult'], ParentType, ContextType, RequireFields<MutationRepriceTableSessionArgs, 'input'>>;
  requestCancellationManualReview?: Resolver<ResolversTypes['SaleCancellationView'], ParentType, ContextType, RequireFields<MutationRequestCancellationManualReviewArgs, 'input'>>;
  requestFullSaleCancellation?: Resolver<ResolversTypes['SaleCancellationView'], ParentType, ContextType, RequireFields<MutationRequestFullSaleCancellationArgs, 'input'>>;
  requestPasswordSetupLink?: Resolver<ResolversTypes['PasswordSetupLinkResponse'], ParentType, ContextType>;
  requestReportExport?: Resolver<ResolversTypes['ReportJobResponse'], ParentType, ContextType, RequireFields<MutationRequestReportExportArgs, 'input'>>;
  requestRewardsCoinGrant?: Resolver<ResolversTypes['RewardsCoinGrant'], ParentType, ContextType, RequireFields<MutationRequestRewardsCoinGrantArgs, 'amount' | 'reason' | 'sourceId'>>;
  requestSaleRefund?: Resolver<ResolversTypes['SaleRefundView'], ParentType, ContextType, RequireFields<MutationRequestSaleRefundArgs, 'input'>>;
  requestTableBill?: Resolver<ResolversTypes['TableSessionResult'], ParentType, ContextType, RequireFields<MutationRequestTableBillArgs, 'input'>>;
  resendEmployeeInvitation?: Resolver<ResolversTypes['InvitationDelivery'], ParentType, ContextType, RequireFields<MutationResendEmployeeInvitationArgs, 'channel' | 'eId'>>;
  resetConfiguration?: Resolver<ResolversTypes['ConfigurationResetResponse'], ParentType, ContextType, RequireFields<MutationResetConfigurationArgs, 'componentName' | 'key' | 'scope'>>;
  resetPrinterSettings?: Resolver<ResolversTypes['PrinterOverview'], ParentType, ContextType, RequireFields<MutationResetPrinterSettingsArgs, 'name'>>;
  resolveRewardsRedemption?: Resolver<ResolversTypes['RewardsRedemption'], ParentType, ContextType, RequireFields<MutationResolveRewardsRedemptionArgs, 'id' | 'outcome' | 'reference'>>;
  restockProduct?: Resolver<Maybe<ResolversTypes['ResponseManageStock']>, ParentType, ContextType, Partial<MutationRestockProductArgs>>;
  restoreCategoryProduct?: Resolver<ResolversTypes['ResponseCategoryProduct'], ParentType, ContextType, RequireFields<MutationRestoreCategoryProductArgs, 'carProId'>>;
  restoreThirdParty?: Resolver<ResolversTypes['ThirdPartyPayload'], ParentType, ContextType, RequireFields<MutationRestoreThirdPartyArgs, 'id'>>;
  retryProductImport?: Resolver<ResolversTypes['ProductImportJobPayload'], ParentType, ContextType, RequireFields<MutationRetryProductImportArgs, 'jobId'>>;
  retryReportJob?: Resolver<ResolversTypes['ReportJobResponse'], ParentType, ContextType, RequireFields<MutationRetryReportJobArgs, 'jobId'>>;
  retryRewardsDelivery?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType, RequireFields<MutationRetryRewardsDeliveryArgs, 'redemptionId'>>;
  returnGoodsToSupplier?: Resolver<ResolversTypes['PurchaseReturnPayload'], ParentType, ContextType, RequireFields<MutationReturnGoodsToSupplierArgs, 'idempotencyKey' | 'qty' | 'reason' | 'receiptLineId'>>;
  reverseCashMovement?: Resolver<ResolversTypes['CashMovementView'], ParentType, ContextType, RequireFields<MutationReverseCashMovementArgs, 'input'>>;
  reverseGoodsReceipt?: Resolver<ResolversTypes['GoodsReceiptPayload'], ParentType, ContextType, RequireFields<MutationReverseGoodsReceiptArgs, 'id' | 'reason'>>;
  revokeEmployeeAccess?: Resolver<ResolversTypes['EmployeeAccessState'], ParentType, ContextType, RequireFields<MutationRevokeEmployeeAccessArgs, 'codeId'>>;
  revokeEmployeeInvitation?: Resolver<ResolversTypes['EmployeesAffected'], ParentType, ContextType, RequireFields<MutationRevokeEmployeeInvitationArgs, 'eId'>>;
  revokePairedDevice?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType, RequireFields<MutationRevokePairedDeviceArgs, 'id'>>;
  revokeRewardsEntitlement?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType, RequireFields<MutationRevokeRewardsEntitlementArgs, 'featureKey' | 'reason'>>;
  revokeRewardsSyncInstallation?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType, RequireFields<MutationRevokeRewardsSyncInstallationArgs, 'installationId'>>;
  saveCashRegister?: Resolver<ResolversTypes['CashRegisterView'], ParentType, ContextType, RequireFields<MutationSaveCashRegisterArgs, 'input'>>;
  saveFloorLayout?: Resolver<ResolversTypes['FloorLayoutResult'], ParentType, ContextType, RequireFields<MutationSaveFloorLayoutArgs, 'tables'>>;
  saveOrderWorkflow?: Resolver<ResolversTypes['SaveOrderWorkflowPayload'], ParentType, ContextType, RequireFields<MutationSaveOrderWorkflowArgs, 'input'>>;
  savePendingSale?: Resolver<ResolversTypes['PendingSaleResult'], ParentType, ContextType, RequireFields<MutationSavePendingSaleArgs, 'input'>>;
  savePrinterSettings?: Resolver<ResolversTypes['PrinterDevice'], ParentType, ContextType, RequireFields<MutationSavePrinterSettingsArgs, 'input'>>;
  saveProductRecipe?: Resolver<ResolversTypes['RecipePayload'], ParentType, ContextType, RequireFields<MutationSaveProductRecipeArgs, 'lines' | 'productId'>>;
  scheduleThirdPartyTaxProfile?: Resolver<ResolversTypes['ThirdPartyProfilesPayload'], ParentType, ContextType, RequireFields<MutationScheduleThirdPartyTaxProfileArgs, 'input' | 'thirdPartyId'>>;
  sendSaleReceiptWhatsapp?: Resolver<ResolversTypes['SendSaleReceiptWhatsappResult'], ParentType, ContextType, RequireFields<MutationSendSaleReceiptWhatsappArgs, 'phone' | 'saleId' | 'sender'>>;
  sendStoreWhatsappCampaign?: Resolver<ResolversTypes['WhatsappCampaignResult'], ParentType, ContextType, RequireFields<MutationSendStoreWhatsappCampaignArgs, 'message' | 'phones'>>;
  sendStoreWhatsappMessage?: Resolver<ResolversTypes['WhatsappSendResult'], ParentType, ContextType, RequireFields<MutationSendStoreWhatsappMessageArgs, 'message' | 'phone'>>;
  setCatalogImageCover?: Resolver<ResolversTypes['CatalogImagesResponse'], ParentType, ContextType, RequireFields<MutationSetCatalogImageCoverArgs, 'entityId' | 'entityType' | 'imageId'>>;
  setClientStatus?: Resolver<Maybe<ResolversTypes['ClientMutationResponse']>, ParentType, ContextType, RequireFields<MutationSetClientStatusArgs, 'clState' | 'cliId'>>;
  setDefaultPrinter?: Resolver<ResolversTypes['PrinterOverview'], ParentType, ContextType, Partial<MutationSetDefaultPrinterArgs>>;
  setDevicePairingRequired?: Resolver<ResolversTypes['DevicePairingSettings'], ParentType, ContextType, RequireFields<MutationSetDevicePairingRequiredArgs, 'required'>>;
  setImageCategoryProduct?: Resolver<ResolversTypes['ResponseCategoryProductImage'], ParentType, ContextType, RequireFields<MutationSetImageCategoryProductArgs, 'input'>>;
  setImageExtraProduct?: Resolver<ResolversTypes['ResponseExtraProductImage'], ParentType, ContextType, RequireFields<MutationSetImageExtraProductArgs, 'input'>>;
  setImageProducts?: Resolver<Maybe<ResolversTypes['ResponseMessageImageProduct']>, ParentType, ContextType, Partial<MutationSetImageProductsArgs>>;
  setOrderBoardColumnSort?: Resolver<ResolversTypes['OrderBoardColumnSortPayload'], ParentType, ContextType, RequireFields<MutationSetOrderBoardColumnSortArgs, 'idStatus' | 'sortMode'>>;
  setPaymentFinancialKind?: Resolver<ResolversTypes['CashPaymentMethodView'], ParentType, ContextType, RequireFields<MutationSetPaymentFinancialKindArgs, 'financialKind' | 'payId'>>;
  setPendingSaleReference?: Resolver<ResolversTypes['PendingSaleResult'], ParentType, ContextType, RequireFields<MutationSetPendingSaleReferenceArgs, 'id'>>;
  setPendingSaleStatus?: Resolver<ResolversTypes['PendingSaleResult'], ParentType, ContextType, RequireFields<MutationSetPendingSaleStatusArgs, 'id' | 'status'>>;
  setPrinterHidden?: Resolver<ResolversTypes['PrinterOverview'], ParentType, ContextType, RequireFields<MutationSetPrinterHiddenArgs, 'hidden' | 'name'>>;
  setProductImportDocuments?: Resolver<ResolversTypes['ProductImportJobPayload'], ParentType, ContextType, RequireFields<MutationSetProductImportDocumentsArgs, 'documents' | 'jobId'>>;
  setProductImportTargetMargin?: Resolver<ResolversTypes['ProductImportJobPayload'], ParentType, ContextType, Partial<MutationSetProductImportTargetMarginArgs>>;
  setScheduleOpenAll?: Resolver<Maybe<ResolversTypes['Response']>, ParentType, ContextType, RequireFields<MutationSetScheduleOpenAllArgs, 'scheduleOpenAll'>>;
  setStoreSchedule?: Resolver<Maybe<ResolversTypes['ResponseScheduleStore']>, ParentType, ContextType, RequireFields<MutationSetStoreScheduleArgs, 'input'>>;
  setStoreScheduleReserve?: Resolver<Maybe<Array<Maybe<ResolversTypes['StoreSchedule']>>>, ParentType, ContextType, RequireFields<MutationSetStoreScheduleReserveArgs, 'input'>>;
  setStoreUsesRecipes?: Resolver<ResolversTypes['StoreSetupDismissResponse'], ParentType, ContextType, RequireFields<MutationSetStoreUsesRecipesArgs, 'value'>>;
  startEmployeeAccessChallenge?: Resolver<ResolversTypes['EmployeeAccessChallenge'], ParentType, ContextType, RequireFields<MutationStartEmployeeAccessChallengeArgs, 'channel' | 'token'>>;
  startLicenseCheckout?: Resolver<ResolversTypes['LicenseCheckout'], ParentType, ContextType, RequireFields<MutationStartLicenseCheckoutArgs, 'idempotencyKey' | 'priceId'>>;
  storeTablesCreate?: Resolver<Maybe<ResolversTypes['StoreTablesResponse']>, ParentType, ContextType, RequireFields<MutationStoreTablesCreateArgs, 'tables'>>;
  submitCashCount?: Resolver<ResolversTypes['CashCountView'], ParentType, ContextType, RequireFields<MutationSubmitCashCountArgs, 'input'>>;
  suspendEmployees?: Resolver<ResolversTypes['EmployeesAffected'], ParentType, ContextType, RequireFields<MutationSuspendEmployeesArgs, 'eIds'>>;
  transferStoreOwnership?: Resolver<ResolversTypes['TransferStoreOwnershipResult'], ParentType, ContextType, RequireFields<MutationTransferStoreOwnershipArgs, 'input'>>;
  transferTableSession?: Resolver<ResolversTypes['TableSessionResult'], ParentType, ContextType, RequireFields<MutationTransferTableSessionArgs, 'input'>>;
  unlinkTable?: Resolver<ResolversTypes['TableSessionResult'], ParentType, ContextType, RequireFields<MutationUnlinkTableArgs, 'input'>>;
  unlockEmployeeAccess?: Resolver<ResolversTypes['EmployeesAffected'], ParentType, ContextType, RequireFields<MutationUnlockEmployeeAccessArgs, 'eId'>>;
  updateAccountingMapping?: Resolver<Array<ResolversTypes['AccountingAccount']>, ParentType, ContextType, RequireFields<MutationUpdateAccountingMappingArgs, 'input'>>;
  updateAvailableProduct?: Resolver<Maybe<ResolversTypes['ResponseAvailableProduct']>, ParentType, ContextType, Partial<MutationUpdateAvailableProductArgs>>;
  updateDashboardComponent?: Resolver<Maybe<ResolversTypes['ResponseDashboardComponent']>, ParentType, ContextType, Partial<MutationUpdateDashboardComponentArgs>>;
  updateDeliveryMethod?: Resolver<ResolversTypes['DeliveryMethod'], ParentType, ContextType, RequireFields<MutationUpdateDeliveryMethodArgs, 'expectedRevision' | 'id' | 'input'>>;
  updateEmployeeRole?: Resolver<ResolversTypes['EmployeeRoleUpdate'], ParentType, ContextType, RequireFields<MutationUpdateEmployeeRoleArgs, 'eId' | 'idRole'>>;
  updateExtProductFoods?: Resolver<Maybe<ResolversTypes['ExtProductFood']>, ParentType, ContextType, Partial<MutationUpdateExtProductFoodsArgs>>;
  updateExtProductOptional?: Resolver<Maybe<ResolversTypes['Response']>, ParentType, ContextType, Partial<MutationUpdateExtProductOptionalArgs>>;
  updateExtProductSubOptional?: Resolver<Maybe<ResolversTypes['ResponseExtProductFoodSubOptional']>, ParentType, ContextType, Partial<MutationUpdateExtProductSubOptionalArgs>>;
  updateManageStock?: Resolver<Maybe<ResolversTypes['ResponseManageStock']>, ParentType, ContextType, Partial<MutationUpdateManageStockArgs>>;
  updateModuleOrder?: Resolver<Maybe<ResolversTypes['UpdateModuleOrderPayload']>, ParentType, ContextType, RequireFields<MutationUpdateModuleOrderArgs, 'input'>>;
  updateMultipleExtProduct?: Resolver<Maybe<ResolversTypes['ResponseExtProduct']>, ParentType, ContextType, Partial<MutationUpdateMultipleExtProductArgs>>;
  updateMultipleProducts?: Resolver<Maybe<Array<Maybe<ResolversTypes['ResponseProduct']>>>, ParentType, ContextType, Partial<MutationUpdateMultipleProductsArgs>>;
  updateOrderStatusPriorities?: Resolver<Maybe<ResolversTypes['OrderStatusResponse']>, ParentType, ContextType, RequireFields<MutationUpdateOrderStatusPrioritiesArgs, 'data'>>;
  updateOrderStatusType?: Resolver<ResolversTypes['OrderStatusType'], ParentType, ContextType, RequireFields<MutationUpdateOrderStatusTypeArgs, 'data'>>;
  updatePaymentMethod?: Resolver<ResolversTypes['PaymentMethod'], ParentType, ContextType, RequireFields<MutationUpdatePaymentMethodArgs, 'input' | 'payId'>>;
  updateProductCategory?: Resolver<Maybe<ResolversTypes['ResponseProduct']>, ParentType, ContextType, RequireFields<MutationUpdateProductCategoryArgs, 'carProId' | 'pId'>>;
  updateProductFoods?: Resolver<Maybe<ResolversTypes['ResponseProduct']>, ParentType, ContextType, Partial<MutationUpdateProductFoodsArgs>>;
  updateProductImportRows?: Resolver<ResolversTypes['ProductImportJobPayload'], ParentType, ContextType, RequireFields<MutationUpdateProductImportRowsArgs, 'jobId' | 'patches'>>;
  updatePurchaseOrder?: Resolver<ResolversTypes['PurchaseOrderPayload'], ParentType, ContextType, RequireFields<MutationUpdatePurchaseOrderArgs, 'id' | 'input'>>;
  updateRewardsChallenge?: Resolver<ResolversTypes['RewardsChallenge'], ParentType, ContextType, RequireFields<MutationUpdateRewardsChallengeArgs, 'expectedRevision' | 'id' | 'name' | 'ruleJson'>>;
  updateRoleMutation?: Resolver<ResolversTypes['UpdateRoleResponse'], ParentType, ContextType, RequireFields<MutationUpdateRoleMutationArgs, 'idRole' | 'input'>>;
  updateRolesPriority?: Resolver<ResolversTypes['UpdateRoleResponse'], ParentType, ContextType, RequireFields<MutationUpdateRolesPriorityArgs, 'roles'>>;
  updateSaleDeliveryStatus?: Resolver<ResolversTypes['SaleDelivery'], ParentType, ContextType, RequireFields<MutationUpdateSaleDeliveryStatusArgs, 'expected' | 'next' | 'saleReference'>>;
  updateStatusProduct?: Resolver<Maybe<ResolversTypes['ResponseProduct']>, ParentType, ContextType, RequireFields<MutationUpdateStatusProductArgs, 'pId'>>;
  updateStoreInfo?: Resolver<Maybe<ResolversTypes['Response']>, ParentType, ContextType, RequireFields<MutationUpdateStoreInfoArgs, 'input'>>;
  updateStoreLegalProfile?: Resolver<ResolversTypes['StoreLegalProfileUpdateResponse'], ParentType, ContextType, RequireFields<MutationUpdateStoreLegalProfileArgs, 'input'>>;
  updateStoreTable?: Resolver<Maybe<ResolversTypes['TableResponse']>, ParentType, ContextType, RequireFields<MutationUpdateStoreTableArgs, 'tableId'>>;
  updateTableSession?: Resolver<ResolversTypes['TableSessionResult'], ParentType, ContextType, RequireFields<MutationUpdateTableSessionArgs, 'input'>>;
  updateThirdParty?: Resolver<ResolversTypes['ThirdPartyPayload'], ParentType, ContextType, RequireFields<MutationUpdateThirdPartyArgs, 'id' | 'input'>>;
  updatedCatWithProducts?: Resolver<Maybe<ResolversTypes['AuthPayload']>, ParentType, ContextType, Partial<MutationUpdatedCatWithProductsArgs>>;
  updatedProducts?: Resolver<Maybe<ResolversTypes['ResponseCategoryProduct']>, ParentType, ContextType, Partial<MutationUpdatedProductsArgs>>;
  upsertConfiguration?: Resolver<ResolversTypes['ConfigurationMutationResponse'], ParentType, ContextType, RequireFields<MutationUpsertConfigurationArgs, 'input'>>;
  upsertConfigurations?: Resolver<ResolversTypes['ConfigurationBulkMutationResponse'], ParentType, ContextType, RequireFields<MutationUpsertConfigurationsArgs, 'inputs'>>;
  upsertGoal?: Resolver<Maybe<ResolversTypes['ResponseGoal']>, ParentType, ContextType, RequireFields<MutationUpsertGoalArgs, 'input'>>;
  upsertSupplierProduct?: Resolver<ResolversTypes['SupplierProductPayload'], ParentType, ContextType, RequireFields<MutationUpsertSupplierProductArgs, 'input'>>;
  validateProductImport?: Resolver<ResolversTypes['ProductImportJobPayload'], ParentType, ContextType, RequireFields<MutationValidateProductImportArgs, 'jobId'>>;
  verifyCancellationProviderSettlement?: Resolver<ResolversTypes['SaleCancellationView'], ParentType, ContextType, RequireFields<MutationVerifyCancellationProviderSettlementArgs, 'input'>>;
  voidExpense?: Resolver<ResolversTypes['ExpensePayload'], ParentType, ContextType, RequireFields<MutationVoidExpenseArgs, 'id' | 'reason'>>;
  voidSupplierInvoice?: Resolver<ResolversTypes['SupplierInvoicePayload'], ParentType, ContextType, RequireFields<MutationVoidSupplierInvoiceArgs, 'id' | 'reason'>>;
  voidSupplierPayment?: Resolver<ResolversTypes['SupplierPaymentPayload'], ParentType, ContextType, RequireFields<MutationVoidSupplierPaymentArgs, 'id' | 'reason'>>;
  voidTableSessionItem?: Resolver<ResolversTypes['TableSessionResult'], ParentType, ContextType, RequireFields<MutationVoidTableSessionItemArgs, 'input'>>;
  withdrawPendingSaleCancellation?: Resolver<ResolversTypes['SaleCancellationView'], ParentType, ContextType, RequireFields<MutationWithdrawPendingSaleCancellationArgs, 'input'>>;
};

export type MyAccessResolvers<ContextType = any, ParentType extends ResolversParentTypes['MyAccess'] = ResolversParentTypes['MyAccess']> = {
  idStore?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  isOwner?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  permissions?: Resolver<ResolversTypes['JSON'], ParentType, ContextType>;
  role?: Resolver<Maybe<ResolversTypes['AccessRole']>, ParentType, ContextType>;
};

export type MyPendingInvitationResolvers<ContextType = any, ParentType extends ResolversParentTypes['MyPendingInvitation'] = ResolversParentTypes['MyPendingInvitation']> = {
  eId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  employeeName?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  expiresAt?: Resolver<ResolversTypes['DateTime'], ParentType, ContextType>;
  idStore?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  roleName?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  storeName?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type MyPendingInvitationsPageResolvers<ContextType = any, ParentType extends ResolversParentTypes['MyPendingInvitationsPage'] = ResolversParentTypes['MyPendingInvitationsPage']> = {
  items?: Resolver<Array<ResolversTypes['MyPendingInvitation']>, ParentType, ContextType>;
  nextPage?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
};

export type MyStoreResolvers<ContextType = any, ParentType extends ResolversParentTypes['MyStore'] = ResolversParentTypes['MyStore']> = {
  idStore?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  isOwner?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  roleName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  storeName?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type OperationPolicyViewResolvers<ContextType = any, ParentType extends ResolversParentTypes['OperationPolicyView'] = ResolversParentTypes['OperationPolicyView']> = {
  anyOf?: Resolver<Array<ResolversTypes['String']>, ParentType, ContextType>;
  kind?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  name?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  type?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type OrderBoardActorResolvers<ContextType = any, ParentType extends ResolversParentTypes['OrderBoardActor'] = ResolversParentTypes['OrderBoardActor']> = {
  employeeId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  employment?: Resolver<Maybe<ResolversTypes['BoardActorEmployment']>, ParentType, ContextType>;
  isOwner?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type OrderBoardColumnResolvers<ContextType = any, ParentType extends ResolversParentTypes['OrderBoardColumn'] = ResolversParentTypes['OrderBoardColumn']> = {
  acceptsDrop?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  allowedTargets?: Resolver<Maybe<Array<ResolversTypes['ID']>>, ParentType, ContextType>;
  backgroundColor?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  category?: Resolver<ResolversTypes['OrderStatusCategory'], ParentType, ContextType>;
  color?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  description?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  itemsDraggable?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  kind?: Resolver<ResolversTypes['OrderBoardColumnKind'], ParentType, ContextType>;
  locked?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  sortMode?: Resolver<ResolversTypes['OrderBoardSortMode'], ParentType, ContextType>;
  state?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  title?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  tone?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
};

export type OrderBoardColumnSortPayloadResolvers<ContextType = any, ParentType extends ResolversParentTypes['OrderBoardColumnSortPayload'] = ResolversParentTypes['OrderBoardColumnSortPayload']> = {
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  message?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type OrderBoardHistoryItemResolvers<ContextType = any, ParentType extends ResolversParentTypes['OrderBoardHistoryItem'] = ResolversParentTypes['OrderBoardHistoryItem']> = {
  actor?: Resolver<Maybe<ResolversTypes['OrderBoardActor']>, ParentType, ContextType>;
  createdAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  fromStatusBackgroundColor?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  fromStatusColor?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  fromStatusId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  fromStatusName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  idStore?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  movedBy?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  movedByName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  pCodeRef?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  stPId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  toStatusBackgroundColor?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  toStatusColor?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  toStatusId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  toStatusName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
};

export type OrderBoardHistoryPageResolvers<ContextType = any, ParentType extends ResolversParentTypes['OrderBoardHistoryPage'] = ResolversParentTypes['OrderBoardHistoryPage']> = {
  currentPage?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  hasMore?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  items?: Resolver<Array<ResolversTypes['OrderBoardHistoryItem']>, ParentType, ContextType>;
  pCodeRef?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  pageSize?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  totalPages?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  totalRecords?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type OrderBoardHistoryPayloadResolvers<ContextType = any, ParentType extends ResolversParentTypes['OrderBoardHistoryPayload'] = ResolversParentTypes['OrderBoardHistoryPayload']> = {
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  data?: Resolver<Maybe<ResolversTypes['OrderBoardHistoryPage']>, ParentType, ContextType>;
  message?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type OrderBoardMovePayloadResolvers<ContextType = any, ParentType extends ResolversParentTypes['OrderBoardMovePayload'] = ResolversParentTypes['OrderBoardMovePayload']> = {
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  data?: Resolver<Maybe<ResolversTypes['OrderBoardMoveResult']>, ParentType, ContextType>;
  message?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type OrderBoardMoveResultResolvers<ContextType = any, ParentType extends ResolversParentTypes['OrderBoardMoveResult'] = ResolversParentTypes['OrderBoardMoveResult']> = {
  changed?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  changedAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  fromStatusId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  pCodeRef?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  toStatusId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  toStatusName?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type OrderNoteResolvers<ContextType = any, ParentType extends ResolversParentTypes['OrderNote'] = ResolversParentTypes['OrderNote']> = {
  authorId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  authorName?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  body?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  createdAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  pCodeRef?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type OrderNotesPayloadResolvers<ContextType = any, ParentType extends ResolversParentTypes['OrderNotesPayload'] = ResolversParentTypes['OrderNotesPayload']> = {
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  notes?: Resolver<Array<ResolversTypes['OrderNote']>, ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type OrderPapuResolvers<ContextType = any, ParentType extends ResolversParentTypes['OrderPapu'] = ResolversParentTypes['OrderPapu']> = {
  id?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  idStore?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  pdpId?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  totalProductsPrice?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  unidProducts?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
};

export type OrderStatusResponseResolvers<ContextType = any, ParentType extends ResolversParentTypes['OrderStatusResponse'] = ResolversParentTypes['OrderStatusResponse']> = {
  data?: Resolver<Maybe<Array<Maybe<ResolversTypes['OrderStatusType']>>>, ParentType, ContextType>;
  errors?: Resolver<Maybe<Array<Maybe<ResolversTypes['errors']>>>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  success?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
};

export type OrderStatusTypeResolvers<ContextType = any, ParentType extends ResolversParentTypes['OrderStatusType'] = ResolversParentTypes['OrderStatusType']> = {
  backgroundColor?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  color?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  createdAt?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
  description?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  idStatus?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  name?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  priority?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  state?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  updatedAt?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
};

export type OrderTotalsResolvers<ContextType = any, ParentType extends ResolversParentTypes['OrderTotals'] = ResolversParentTypes['OrderTotals']> = {
  exactValue?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  key?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  name?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  numericValue?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  unit?: Resolver<Maybe<ResolversTypes['SaleTotalUnit']>, ParentType, ContextType>;
  value?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
};

export type OrderWorkflowResolvers<ContextType = any, ParentType extends ResolversParentTypes['OrderWorkflow'] = ResolversParentTypes['OrderWorkflow']> = {
  enabled?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  statuses?: Resolver<Array<ResolversTypes['OrderWorkflowStatus']>, ParentType, ContextType>;
  transitions?: Resolver<Array<ResolversTypes['OrderWorkflowTransition']>, ParentType, ContextType>;
  version?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type OrderWorkflowStatusResolvers<ContextType = any, ParentType extends ResolversParentTypes['OrderWorkflowStatus'] = ResolversParentTypes['OrderWorkflowStatus']> = {
  backgroundColor?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  category?: Resolver<ResolversTypes['OrderStatusCategory'], ParentType, ContextType>;
  color?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  custom?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  description?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  idStatus?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  locked?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  name?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  priority?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  state?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type OrderWorkflowTransitionResolvers<ContextType = any, ParentType extends ResolversParentTypes['OrderWorkflowTransition'] = ResolversParentTypes['OrderWorkflowTransition']> = {
  fromStatusId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  toStatusId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
};

export type PaginationResolvers<ContextType = any, ParentType extends ResolversParentTypes['Pagination'] = ResolversParentTypes['Pagination']> = {
  currentPage?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  totalPages?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  totalRecords?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
};

export type PairedDeviceResolvers<ContextType = any, ParentType extends ResolversParentTypes['PairedDevice'] = ResolversParentTypes['PairedDevice']> = {
  activeUsers?: Resolver<Array<ResolversTypes['PairedDeviceUser']>, ParentType, ContextType>;
  createdAt?: Resolver<ResolversTypes['DateTime'], ParentType, ContextType>;
  current?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  lastIp?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  lastSeenAt?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
  name?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  revokedAt?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
  userAgent?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
};

export type PairedDeviceUserResolvers<ContextType = any, ParentType extends ResolversParentTypes['PairedDeviceUser'] = ResolversParentTypes['PairedDeviceUser']> = {
  email?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  lastActiveAt?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
  name?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  temporary?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  userId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
};

export type PasswordSetupLinkResponseResolvers<ContextType = any, ParentType extends ResolversParentTypes['PasswordSetupLinkResponse'] = ResolversParentTypes['PasswordSetupLinkResponse']> = {
  message?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type PaymentMethodResolvers<ContextType = any, ParentType extends ResolversParentTypes['PaymentMethod'] = ResolversParentTypes['PaymentMethod']> = {
  createdAt?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  icon?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  name?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  payId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  paymentPriority?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  state?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  updatedAt?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
};

export type PendingReceiptLineResolvers<ContextType = any, ParentType extends ResolversParentTypes['PendingReceiptLine'] = ResolversParentTypes['PendingReceiptLine']> = {
  pending?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  receiptId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  receiptLineId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  receiptNumber?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  unitCost?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  unitId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  unitName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  unitType?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type PendingReceiptLinesPayloadResolvers<ContextType = any, ParentType extends ResolversParentTypes['PendingReceiptLinesPayload'] = ResolversParentTypes['PendingReceiptLinesPayload']> = {
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  items?: Resolver<Array<ResolversTypes['PendingReceiptLine']>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type PendingSaleResolvers<ContextType = any, ParentType extends ResolversParentTypes['PendingSale'] = ResolversParentTypes['PendingSale']> = {
  claimedBy?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  completedAt?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
  createdAt?: Resolver<ResolversTypes['DateTime'], ParentType, ContextType>;
  createdBy?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  customerDocument?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  customerName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  customerPhone?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  itemCount?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  lockedByOther?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  reference?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  saleReference?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  snapshot?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  status?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  ticket?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  total?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  updatedAt?: Resolver<ResolversTypes['DateTime'], ParentType, ContextType>;
  version?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type PendingSaleRefundResolvers<ContextType = any, ParentType extends ResolversParentTypes['PendingSaleRefund'] = ResolversParentTypes['PendingSaleRefund']> = {
  ageDays?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  amountMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  reason?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  requestedAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  requestedBy?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  saleId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  saleReference?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type PendingSaleResultResolvers<ContextType = any, ParentType extends ResolversParentTypes['PendingSaleResult'] = ResolversParentTypes['PendingSaleResult']> = {
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  message?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  pendingSale?: Resolver<Maybe<ResolversTypes['PendingSale']>, ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type PermissionCatalogResolvers<ContextType = any, ParentType extends ResolversParentTypes['PermissionCatalog'] = ResolversParentTypes['PermissionCatalog']> = {
  actionLabels?: Resolver<ResolversTypes['JSON'], ParentType, ContextType>;
  actions?: Resolver<Array<ResolversTypes['String']>, ParentType, ContextType>;
  operations?: Resolver<Array<ResolversTypes['OperationPolicyView']>, ParentType, ContextType>;
  views?: Resolver<Array<ResolversTypes['PermissionViewDefinition']>, ParentType, ContextType>;
};

export type PermissionViewDefinitionResolvers<ContextType = any, ParentType extends ResolversParentTypes['PermissionViewDefinition'] = ResolversParentTypes['PermissionViewDefinition']> = {
  actions?: Resolver<Array<ResolversTypes['String']>, ParentType, ContextType>;
  label?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  view?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type PreviousCashFloatResolvers<ContextType = any, ParentType extends ResolversParentTypes['PreviousCashFloat'] = ResolversParentTypes['PreviousCashFloat']> = {
  closedAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  retainedMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type PrintReceiptSampleResponseResolvers<ContextType = any, ParentType extends ResolversParentTypes['PrintReceiptSampleResponse'] = ResolversParentTypes['PrintReceiptSampleResponse']> = {
  message?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type PrintSaleTicketResponseResolvers<ContextType = any, ParentType extends ResolversParentTypes['PrintSaleTicketResponse'] = ResolversParentTypes['PrintSaleTicketResponse']> = {
  data?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type PrinterDeviceResolvers<ContextType = any, ParentType extends ResolversParentTypes['PrinterDevice'] = ResolversParentTypes['PrinterDevice']> = {
  alias?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  configuredKeys?: Resolver<Array<ResolversTypes['String']>, ParentType, ContextType>;
  description?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  eligible?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  hidden?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  isConfiguredDefault?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  isSystemDefault?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  listed?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  model?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  name?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  pendingJobs?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  profile?: Resolver<ResolversTypes['PrinterDeviceProfile'], ParentType, ContextType>;
  protocol?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  provenance?: Resolver<Array<ResolversTypes['PrinterProfileProvenance']>, ParentType, ContextType>;
  reasons?: Resolver<Array<ResolversTypes['String']>, ParentType, ContextType>;
  removable?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  roles?: Resolver<Array<ResolversTypes['String']>, ParentType, ContextType>;
  state?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  transient?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  transport?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type PrinterDeviceProfileResolvers<ContextType = any, ParentType extends ResolversParentTypes['PrinterDeviceProfile'] = ResolversParentTypes['PrinterDeviceProfile']> = {
  autoCut?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  codePage?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  codePageId?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  cut?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  cutFeed?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  dither?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  drawer?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  kanjiOff?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  qr?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  raster?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  threshold?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  widthDots?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type PrinterOverviewResolvers<ContextType = any, ParentType extends ResolversParentTypes['PrinterOverview'] = ResolversParentTypes['PrinterOverview']> = {
  available?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  defaultPrinter?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  devices?: Resolver<Array<ResolversTypes['PrinterDevice']>, ParentType, ContextType>;
  driverErrors?: Resolver<Array<ResolversTypes['String']>, ParentType, ContextType>;
  effectivePrinter?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  port?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  roles?: Resolver<Array<ResolversTypes['PrinterRoleAssignment']>, ParentType, ContextType>;
};

export type PrinterProfileProvenanceResolvers<ContextType = any, ParentType extends ResolversParentTypes['PrinterProfileProvenance'] = ResolversParentTypes['PrinterProfileProvenance']> = {
  key?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  source?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type PrinterRoleAssignmentResolvers<ContextType = any, ParentType extends ResolversParentTypes['PrinterRoleAssignment'] = ResolversParentTypes['PrinterRoleAssignment']> = {
  printer?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  role?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type PrinterTestResultResolvers<ContextType = any, ParentType extends ResolversParentTypes['PrinterTestResult'] = ResolversParentTypes['PrinterTestResult']> = {
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  jobId?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  message?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  uncertain?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type ProductDisableImpactResolvers<ContextType = any, ParentType extends ResolversParentTypes['ProductDisableImpact'] = ResolversParentTypes['ProductDisableImpact']> = {
  name?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  pId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  state?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  totalReserved?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  totalUnits?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  units?: Resolver<Array<ResolversTypes['ProductDisableImpactUnit']>, ParentType, ContextType>;
};

export type ProductDisableImpactUnitResolvers<ContextType = any, ParentType extends ResolversParentTypes['ProductDisableImpactUnit'] = ResolversParentTypes['ProductDisableImpactUnit']> = {
  name?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  reserved?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  stock?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  unitId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  unitType?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type ProductFoodResolvers<ContextType = any, ParentType extends ResolversParentTypes['ProductFood'] = ResolversParentTypes['ProductFood']> = {
  ExtProductFoodOptional?: Resolver<Maybe<Array<Maybe<ResolversTypes['ExtProductFoodOptional']>>>, ParentType, ContextType>;
  ExtProductFoodsAll?: Resolver<Maybe<Array<Maybe<ResolversTypes['ExtProductFood']>>>, ParentType, ContextType>;
  ProAssurance?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  ProBarCode?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  ProDelivery?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  ProDescription?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  ProDescuento?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  ProHeight?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  ProImage?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  ProLength?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  ProOutstanding?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  ProPrice?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  ProProtegido?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  ProQuantity?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  ProStar?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  ProUniDisponibles?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  ProVoltaje?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  ProWeight?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  ProWidth?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  ValueDelivery?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  area?: Resolver<Maybe<Array<Maybe<ResolversTypes['Area']>>>, ParentType, ContextType>;
  availableStock?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  cId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  caId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  carProId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  catalogProductId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  catalogState?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  colorId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  createdAt?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
  ctId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  dId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  extrasCount?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  fId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  feat?: Resolver<Maybe<Array<Maybe<ResolversTypes['Feature']>>>, ParentType, ContextType>;
  free?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  getAllAvailableProduct?: Resolver<Maybe<Array<Maybe<ResolversTypes['AvailableProduct']>>>, ParentType, ContextType>;
  getOneTags?: Resolver<Maybe<ResolversTypes['TagsProduct']>, ParentType, ContextType>;
  getStore?: Resolver<Maybe<ResolversTypes['Store']>, ParentType, ContextType>;
  idStore?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  itemType?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  manageStock?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
  maxStock?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  minStock?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  pCode?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  pId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  pName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  pState?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  priceIncludesTax?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
  product_availables?: Resolver<Maybe<Array<Maybe<ResolversTypes['AvailableProduct']>>>, ParentType, ContextType>;
  reservedStock?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  sTateLogistic?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  shortageStock?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  sizeId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  stock?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  stockStatus?: Resolver<Maybe<ResolversTypes['ProductStockStatus']>, ParentType, ContextType>;
  supplyType?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  taxCode?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  taxPreview?: Resolver<Maybe<ResolversTypes['ProductTaxPreview']>, ParentType, ContextType>;
  tgId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  totalSold?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  tpId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  updatedAt?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
  vat?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
};

export type ProductFoodsResultAllResolvers<ContextType = any, ParentType extends ResolversParentTypes['ProductFoodsResultAll'] = ResolversParentTypes['ProductFoodsResultAll']> = {
  data?: Resolver<Maybe<Array<Maybe<ResolversTypes['ProductFood']>>>, ParentType, ContextType>;
  message?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  pagination?: Resolver<ResolversTypes['Pagination'], ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type ProductImportDocumentResolvers<ContextType = any, ParentType extends ResolversParentTypes['ProductImportDocument'] = ResolversParentTypes['ProductImportDocument']> = {
  docKind?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  docNumber?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  docPrefix?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  dueDate?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  issueDate?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  key?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  supplierId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  supplierName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
};

export type ProductImportFileResolvers<ContextType = any, ParentType extends ResolversParentTypes['ProductImportFile'] = ResolversParentTypes['ProductImportFile']> = {
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  contentBase64?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  fileName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  mimeType?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type ProductImportIssueResolvers<ContextType = any, ParentType extends ResolversParentTypes['ProductImportIssue'] = ResolversParentTypes['ProductImportIssue']> = {
  code?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  field?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  level?: Resolver<ResolversTypes['ProductImportIssueLevel'], ParentType, ContextType>;
  message?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type ProductImportJobResolvers<ContextType = any, ParentType extends ResolversParentTypes['ProductImportJob'] = ResolversParentTypes['ProductImportJob']> = {
  confirmedAt?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  createdAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  createdBy?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  createdByName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  documents?: Resolver<Array<ResolversTypes['ProductImportDocument']>, ParentType, ContextType>;
  error?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  failedRows?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  fileName?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  finishedAt?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  processedRows?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  report?: Resolver<Maybe<ResolversTypes['ProductImportReport']>, ParentType, ContextType>;
  status?: Resolver<ResolversTypes['ProductImportStatus'], ParentType, ContextType>;
  summary?: Resolver<Maybe<ResolversTypes['ProductImportSummary']>, ParentType, ContextType>;
  totalRows?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type ProductImportJobPageResolvers<ContextType = any, ParentType extends ResolversParentTypes['ProductImportJobPage'] = ResolversParentTypes['ProductImportJobPage']> = {
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  items?: Resolver<Array<ResolversTypes['ProductImportJob']>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  total?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type ProductImportJobPayloadResolvers<ContextType = any, ParentType extends ResolversParentTypes['ProductImportJobPayload'] = ResolversParentTypes['ProductImportJobPayload']> = {
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  job?: Resolver<Maybe<ResolversTypes['ProductImportJob']>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type ProductImportMatchResolvers<ContextType = any, ParentType extends ResolversParentTypes['ProductImportMatch'] = ResolversParentTypes['ProductImportMatch']> = {
  barcode?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  exact?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  name?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  productId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  reason?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  salePrice?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  sku?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  stock?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type ProductImportNameCountResolvers<ContextType = any, ParentType extends ResolversParentTypes['ProductImportNameCount'] = ResolversParentTypes['ProductImportNameCount']> = {
  name?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  rows?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type ProductImportProfitResolvers<ContextType = any, ParentType extends ResolversParentTypes['ProductImportProfit'] = ResolversParentTypes['ProductImportProfit']> = {
  grossProfitUnit?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  investment?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  marginPercent?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  potentialProfit?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  potentialSale?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  priceIncludesTax?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
  saleBase?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  salePrice?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  status?: Resolver<ResolversTypes['ProductImportProfitStatus'], ParentType, ContextType>;
  taxAmount?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  taxCode?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  taxLabel?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  taxRate?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  unitCost?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  valuedUnitCost?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
};

export type ProductImportProgressResolvers<ContextType = any, ParentType extends ResolversParentTypes['ProductImportProgress'] = ResolversParentTypes['ProductImportProgress']> = {
  failedRows?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  jobId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  processedRows?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  status?: Resolver<ResolversTypes['ProductImportStatus'], ParentType, ContextType>;
  totalRows?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type ProductImportReportResolvers<ContextType = any, ParentType extends ResolversParentTypes['ProductImportReport'] = ResolversParentTypes['ProductImportReport']> = {
  categoriesCreated?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  created?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  durationMs?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  failed?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  inventoryValue?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  journalEntries?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  lossRows?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  potentialProfit?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  potentialSale?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  purchasesRegistered?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  skipped?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  stockMovements?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  supplierLinks?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  taxDistribution?: Resolver<Array<ResolversTypes['ProductImportTaxBucket']>, ParentType, ContextType>;
  unitsIn?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  updated?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  weightedMarginPercent?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
};

export type ProductImportRowResolvers<ContextType = any, ParentType extends ResolversParentTypes['ProductImportRow'] = ResolversParentTypes['ProductImportRow']> = {
  action?: Resolver<ResolversTypes['ProductImportAction'], ParentType, ContextType>;
  adjustReason?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  barcode?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  category?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  categoryId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  costIncludesTax?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
  createCategory?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  currentStock?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  documentKey?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  error?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  issues?: Resolver<Array<ResolversTypes['ProductImportIssue']>, ParentType, ContextType>;
  kind?: Resolver<ResolversTypes['ProductImportRowKind'], ParentType, ContextType>;
  linkSupplier?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  matchProductId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  matches?: Resolver<Array<ResolversTypes['ProductImportMatch']>, ParentType, ContextType>;
  name?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  productId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  profit?: Resolver<Maybe<ResolversTypes['ProductImportProfit']>, ParentType, ContextType>;
  purchaseDestination?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  purchaseTaxCode?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  quantity?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  quantityMode?: Resolver<ResolversTypes['ProductImportQuantityMode'], ParentType, ContextType>;
  resultingStock?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  rowNumber?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  salePrice?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  sku?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  state?: Resolver<ResolversTypes['ProductImportRowState'], ParentType, ContextType>;
  stockMode?: Resolver<ResolversTypes['ProductImportStockMode'], ParentType, ContextType>;
  supplier?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  supplierId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  supplierSku?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  taxCode?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  unitCost?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  updateFields?: Resolver<Array<ResolversTypes['ProductImportField']>, ParentType, ContextType>;
};

export type ProductImportRowPageResolvers<ContextType = any, ParentType extends ResolversParentTypes['ProductImportRowPage'] = ResolversParentTypes['ProductImportRowPage']> = {
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  items?: Resolver<Array<ResolversTypes['ProductImportRow']>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  total?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type ProductImportSummaryResolvers<ContextType = any, ParentType extends ResolversParentTypes['ProductImportSummary'] = ResolversParentTypes['ProductImportSummary']> = {
  ambiguousRows?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  categoriesToCreate?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  decisionRows?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  duplicateRows?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  errorRows?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  existingRows?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  fileCategories?: Resolver<Array<ResolversTypes['ProductImportNameCount']>, ParentType, ContextType>;
  fileSuppliers?: Resolver<Array<ResolversTypes['ProductImportNameCount']>, ParentType, ContextType>;
  investment?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  lossRows?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  newRows?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  potentialProfit?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  potentialSale?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  purchases?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  skippedRows?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  supplierLinks?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  targetMarginPercent?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  taxDistribution?: Resolver<Array<ResolversTypes['ProductImportTaxBucket']>, ParentType, ContextType>;
  toCreate?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  toUpdate?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  totalRows?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  unitsIn?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  unknownProfitRows?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  unresolvedCategories?: Resolver<Array<ResolversTypes['ProductImportNameCount']>, ParentType, ContextType>;
  unresolvedSuppliers?: Resolver<Array<ResolversTypes['ProductImportNameCount']>, ParentType, ContextType>;
  warningRows?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  weightedMarginPercent?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
};

export type ProductImportTaxBucketResolvers<ContextType = any, ParentType extends ResolversParentTypes['ProductImportTaxBucket'] = ResolversParentTypes['ProductImportTaxBucket']> = {
  label?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  rows?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  saleBase?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  taxAmount?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  taxCode?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
};

export type ProductInventorySummaryResolvers<ContextType = any, ParentType extends ResolversParentTypes['ProductInventorySummary'] = ResolversParentTypes['ProductInventorySummary']> = {
  available?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  lowStock?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  managed?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  outOfStock?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  overStock?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  stockValue?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  total?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  unmanaged?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type ProductMovementResolvers<ContextType = any, ParentType extends ResolversParentTypes['ProductMovement'] = ResolversParentTypes['ProductMovement']> = {
  idProduct?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  productName?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  totalMovements?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type ProductProfitabilityResolvers<ContextType = any, ParentType extends ResolversParentTypes['ProductProfitability'] = ResolversParentTypes['ProductProfitability']> = {
  alert?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  history?: Resolver<Maybe<ResolversTypes['ProductProfitabilityHistory']>, ParentType, ContextType>;
  period?: Resolver<ResolversTypes['ProductProfitabilityPeriod'], ParentType, ContextType>;
  priceIncludesTax?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
  productId?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  productName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  reasons?: Resolver<Array<ResolversTypes['ProductProfitabilityReason']>, ParentType, ContextType>;
  recommendations?: Resolver<Array<ResolversTypes['ProductProfitabilityRecommendation']>, ParentType, ContextType>;
  replacement?: Resolver<Maybe<ResolversTypes['ProductProfitabilityReplacement']>, ParentType, ContextType>;
  supplierName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  targetMarginPct?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  taxLabel?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  unit?: Resolver<ResolversTypes['ProductProfitabilityUnit'], ParentType, ContextType>;
  verdict?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type ProductProfitabilityHistoryResolvers<ContextType = any, ParentType extends ResolversParentTypes['ProductProfitabilityHistory'] = ResolversParentTypes['ProductProfitabilityHistory']> = {
  cost?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  marginPct?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  markupPct?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  profit?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  revenueExTax?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  units?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  verdict?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type ProductProfitabilityPeriodResolvers<ContextType = any, ParentType extends ResolversParentTypes['ProductProfitabilityPeriod'] = ResolversParentTypes['ProductProfitabilityPeriod']> = {
  endAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  startAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type ProductProfitabilityReasonResolvers<ContextType = any, ParentType extends ResolversParentTypes['ProductProfitabilityReason'] = ResolversParentTypes['ProductProfitabilityReason']> = {
  amount?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  code?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  percent?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  severity?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  units?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
};

export type ProductProfitabilityRecommendationResolvers<ContextType = any, ParentType extends ResolversParentTypes['ProductProfitabilityRecommendation'] = ResolversParentTypes['ProductProfitabilityRecommendation']> = {
  code?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  cost?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  price?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
};

export type ProductProfitabilityReplacementResolvers<ContextType = any, ParentType extends ResolversParentTypes['ProductProfitabilityReplacement'] = ResolversParentTypes['ProductProfitabilityReplacement']> = {
  cost?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  marginPct?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  profit?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  verdict?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type ProductProfitabilityTrendPointResolvers<ContextType = any, ParentType extends ResolversParentTypes['ProductProfitabilityTrendPoint'] = ResolversParentTypes['ProductProfitabilityTrendPoint']> = {
  cost?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  endAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  marginPct?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  month?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  profit?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  revenueExTax?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  startAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  taxedPeriod?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  units?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  verdict?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type ProductProfitabilityUnitResolvers<ContextType = any, ParentType extends ResolversParentTypes['ProductProfitabilityUnit'] = ResolversParentTypes['ProductProfitabilityUnit']> = {
  base?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  cost?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  costSource?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  marginPct?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  markupPct?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  price?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  profit?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  tax?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  verdict?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type ProductSalesByMonthResolvers<ContextType = any, ParentType extends ResolversParentTypes['ProductSalesByMonth'] = ResolversParentTypes['ProductSalesByMonth']> = {
  isPartial?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  months?: Resolver<Array<ResolversTypes['ProductSalesMonth']>, ParentType, ContextType>;
  productId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  timezone?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  year?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type ProductSalesMonthResolvers<ContextType = any, ParentType extends ResolversParentTypes['ProductSalesMonth'] = ResolversParentTypes['ProductSalesMonth']> = {
  discountedRevenue?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  grossRevenue?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  month?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  refundedUnits?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  soldRevenue?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  unitsSold?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type ProductStockMovementResolvers<ContextType = any, ParentType extends ResolversParentTypes['ProductStockMovement'] = ResolversParentTypes['ProductStockMovement']> = {
  createdAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  delta?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  kind?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  label?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  reason?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
};

export type ProductStockMovementsMonthResolvers<ContextType = any, ParentType extends ResolversParentTypes['ProductStockMovementsMonth'] = ResolversParentTypes['ProductStockMovementsMonth']> = {
  adjustments?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  entries?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  month?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  net?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  refunds?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  sales?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type ProductTaxChangeResolvers<ContextType = any, ParentType extends ResolversParentTypes['ProductTaxChange'] = ResolversParentTypes['ProductTaxChange']> = {
  actorId?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  createdAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  field?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  nextValue?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  pId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  previousValue?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  source?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type ProductTaxChangePageResolvers<ContextType = any, ParentType extends ResolversParentTypes['ProductTaxChangePage'] = ResolversParentTypes['ProductTaxChangePage']> = {
  items?: Resolver<Array<ResolversTypes['ProductTaxChange']>, ParentType, ContextType>;
  max?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  page?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  total?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type ProductTaxPreviewResolvers<ContextType = any, ParentType extends ResolversParentTypes['ProductTaxPreview'] = ResolversParentTypes['ProductTaxPreview']> = {
  amountPerUnit?: Resolver<Maybe<ResolversTypes['Money']>, ParentType, ContextType>;
  base?: Resolver<ResolversTypes['Money'], ParentType, ContextType>;
  code?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  included?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  label?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  rate?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  source?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  tax?: Resolver<ResolversTypes['Money'], ParentType, ContextType>;
  warning?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
};

export type ProfitAndLossResolvers<ContextType = any, ParentType extends ResolversParentTypes['ProfitAndLoss'] = ResolversParentTypes['ProfitAndLoss']> = {
  costOfSales?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  costRecorded?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  expenses?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  from?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  grossMargin?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  grossProfit?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  incomplete?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  incompleteReasons?: Resolver<Array<ResolversTypes['String']>, ParentType, ContextType>;
  netProfit?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  netRevenue?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  operatingProfit?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  operatingRevenue?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  otherIncome?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  salesReturns?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  to?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type PurchaseOrderResolvers<ContextType = any, ParentType extends ResolversParentTypes['PurchaseOrder'] = ResolversParentTypes['PurchaseOrder']> = {
  approvedAt?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  approvedBy?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  closeReason?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  closedAt?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  closedBy?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  createdAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  createdBy?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  currency?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  expectedDate?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  issueDate?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  lines?: Resolver<Array<ResolversTypes['PurchaseOrderLine']>, ParentType, ContextType>;
  notes?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  number?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  status?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  subtotal?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  supplierName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  tax?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  thirdPartyId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  total?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type PurchaseOrderLineResolvers<ContextType = any, ParentType extends ResolversParentTypes['PurchaseOrderLine'] = ResolversParentTypes['PurchaseOrderLine']> = {
  base?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  description?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  lineNo?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  qtyInvoiced?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  qtyOrdered?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  qtyReceived?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  tax?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  taxCode?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  unitId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  unitName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  unitPrice?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  unitType?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type PurchaseOrderPageResolvers<ContextType = any, ParentType extends ResolversParentTypes['PurchaseOrderPage'] = ResolversParentTypes['PurchaseOrderPage']> = {
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  items?: Resolver<Array<ResolversTypes['PurchaseOrder']>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  total?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type PurchaseOrderPayloadResolvers<ContextType = any, ParentType extends ResolversParentTypes['PurchaseOrderPayload'] = ResolversParentTypes['PurchaseOrderPayload']> = {
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  order?: Resolver<Maybe<ResolversTypes['PurchaseOrder']>, ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type PurchaseOrderSummaryResolvers<ContextType = any, ParentType extends ResolversParentTypes['PurchaseOrderSummary'] = ResolversParentTypes['PurchaseOrderSummary']> = {
  approved?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  asOf?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  cancelled?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  closed?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  draft?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  overdue?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  partiallyReceived?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  received?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  total?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type PurchaseOrderSummaryPayloadResolvers<ContextType = any, ParentType extends ResolversParentTypes['PurchaseOrderSummaryPayload'] = ResolversParentTypes['PurchaseOrderSummaryPayload']> = {
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  summary?: Resolver<Maybe<ResolversTypes['PurchaseOrderSummary']>, ParentType, ContextType>;
};

export type PurchaseResultResolvers<ContextType = any, ParentType extends ResolversParentTypes['PurchaseResult'] = ResolversParentTypes['PurchaseResult']> = {
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type PurchaseReturnPayloadResolvers<ContextType = any, ParentType extends ResolversParentTypes['PurchaseReturnPayload'] = ResolversParentTypes['PurchaseReturnPayload']> = {
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  cost?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  id?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  number?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  replayed?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type PurchaseTrendPayloadResolvers<ContextType = any, ParentType extends ResolversParentTypes['PurchaseTrendPayload'] = ResolversParentTypes['PurchaseTrendPayload']> = {
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  credits?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  items?: Resolver<Array<ResolversTypes['PurchaseTrendPoint']>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  purchases?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  total?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type PurchaseTrendPointResolvers<ContextType = any, ParentType extends ResolversParentTypes['PurchaseTrendPoint'] = ResolversParentTypes['PurchaseTrendPoint']> = {
  credits?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  date?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  net?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  purchases?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type QueryResolvers<ContextType = any, ParentType extends ResolversParentTypes['Query'] = ResolversParentTypes['Query']> = {
  ExtProductFoodsAll?: Resolver<Maybe<Array<Maybe<ResolversTypes['ExtProductFood']>>>, ParentType, ContextType, Partial<QueryExtProductFoodsAllArgs>>;
  ExtProductFoodsDeleted?: Resolver<Maybe<Array<Maybe<ResolversTypes['ExtProductFood']>>>, ParentType, ContextType, RequireFields<QueryExtProductFoodsDeletedArgs, 'pId'>>;
  ExtProductFoodsInStock?: Resolver<Maybe<Array<Maybe<ResolversTypes['ExtProductFood']>>>, ParentType, ContextType>;
  ExtProductFoodsLogis?: Resolver<Maybe<Array<Maybe<ResolversTypes['ExtProductFood']>>>, ParentType, ContextType, Partial<QueryExtProductFoodsLogisArgs>>;
  ExtProductFoodsOne?: Resolver<Maybe<ResolversTypes['ExtProductFood']>, ParentType, ContextType, Partial<QueryExtProductFoodsOneArgs>>;
  ExtProductFoodsOptionalAll?: Resolver<Maybe<Array<Maybe<ResolversTypes['ExtProductFoodOptional']>>>, ParentType, ContextType, Partial<QueryExtProductFoodsOptionalAllArgs>>;
  ExtProductFoodsOptionalDeleted?: Resolver<Maybe<Array<Maybe<ResolversTypes['DeletedProductOption']>>>, ParentType, ContextType, RequireFields<QueryExtProductFoodsOptionalDeletedArgs, 'pId'>>;
  ExtProductFoodsOptionalOne?: Resolver<Maybe<ResolversTypes['ExtProductFoodOptional']>, ParentType, ContextType, Partial<QueryExtProductFoodsOptionalOneArgs>>;
  ExtProductFoodsSubOptionalAll?: Resolver<Maybe<Array<Maybe<ResolversTypes['ExtProductFoodSubOptional']>>>, ParentType, ContextType, Partial<QueryExtProductFoodsSubOptionalAllArgs>>;
  ExtProductFoodsSubOptionalOne?: Resolver<Maybe<ResolversTypes['ExtProductFoodSubOptional']>, ParentType, ContextType, Partial<QueryExtProductFoodsSubOptionalOneArgs>>;
  accountingAccounts?: Resolver<Array<ResolversTypes['AccountingAccount']>, ParentType, ContextType>;
  areas?: Resolver<Maybe<Array<Maybe<ResolversTypes['Area']>>>, ParentType, ContextType, RequireFields<QueryAreasArgs, 'umId'>>;
  cashManagementContext?: Resolver<ResolversTypes['CashManagementContext'], ParentType, ContextType>;
  cashSchemaStatus?: Resolver<ResolversTypes['CashSchemaStatus'], ParentType, ContextType>;
  catProducts?: Resolver<Maybe<Array<Maybe<ResolversTypes['catProducts']>>>, ParentType, ContextType>;
  catProductsAll?: Resolver<Maybe<Array<Maybe<ResolversTypes['catProducts']>>>, ParentType, ContextType, Partial<QueryCatProductsAllArgs>>;
  catProductsLogis?: Resolver<Maybe<Array<Maybe<ResolversTypes['catProducts']>>>, ParentType, ContextType, Partial<QueryCatProductsLogisArgs>>;
  catProductsOne?: Resolver<Maybe<ResolversTypes['catProducts']>, ParentType, ContextType, Partial<QueryCatProductsOneArgs>>;
  catProductsPaginated?: Resolver<ResolversTypes['CategoryProductsPaginatedResult'], ParentType, ContextType, RequireFields<QueryCatProductsPaginatedArgs, 'max' | 'mode' | 'page'>>;
  catalogImages?: Resolver<Array<ResolversTypes['CatalogImage']>, ParentType, ContextType, RequireFields<QueryCatalogImagesArgs, 'entityId' | 'entityType'>>;
  cities?: Resolver<Maybe<Array<Maybe<ResolversTypes['City']>>>, ParentType, ContextType, RequireFields<QueryCitiesArgs, 'dId'>>;
  countries?: Resolver<Maybe<Array<Maybe<ResolversTypes['Country']>>>, ParentType, ContextType>;
  currentNumber?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  dashboardComponent?: Resolver<Maybe<ResolversTypes['DashboardComponent']>, ParentType, ContextType, RequireFields<QueryDashboardComponentArgs, 'id'>>;
  dashboardComponents?: Resolver<Maybe<Array<Maybe<ResolversTypes['DashboardComponent']>>>, ParentType, ContextType>;
  department?: Resolver<Maybe<Array<Maybe<ResolversTypes['Department']>>>, ParentType, ContextType>;
  departments?: Resolver<Maybe<Array<Maybe<ResolversTypes['Department']>>>, ParentType, ContextType, RequireFields<QueryDepartmentsArgs, 'cId'>>;
  devicePairingSettings?: Resolver<ResolversTypes['DevicePairingSettings'], ParentType, ContextType>;
  downloadReport?: Resolver<ResolversTypes['ReportDownloadResponse'], ParentType, ContextType, RequireFields<QueryDownloadReportArgs, 'jobId'>>;
  economicActivities?: Resolver<Array<ResolversTypes['EconomicActivity']>, ParentType, ContextType, Partial<QueryEconomicActivitiesArgs>>;
  employee?: Resolver<Maybe<ResolversTypes['EmployeeMember']>, ParentType, ContextType, RequireFields<QueryEmployeeArgs, 'eId'>>;
  employeeAccessPreview?: Resolver<ResolversTypes['EmployeeAccessPreview'], ParentType, ContextType, RequireFields<QueryEmployeeAccessPreviewArgs, 'token'>>;
  employeeAccessStatus?: Resolver<ResolversTypes['EmployeeAccessState'], ParentType, ContextType, RequireFields<QueryEmployeeAccessStatusArgs, 'codeId'>>;
  employeeActivity?: Resolver<ResolversTypes['EmployeeActivityResponse'], ParentType, ContextType, Partial<QueryEmployeeActivityArgs>>;
  employeeCashSession?: Resolver<Maybe<ResolversTypes['EmployeeCashSessionDetail']>, ParentType, ContextType, RequireFields<QueryEmployeeCashSessionArgs, 'eId' | 'sessionId'>>;
  employeeCashSessions?: Resolver<ResolversTypes['EmployeeCashSessionsPage'], ParentType, ContextType, RequireFields<QueryEmployeeCashSessionsArgs, 'eId'>>;
  employeeInvitationPreview?: Resolver<ResolversTypes['InvitationPreview'], ParentType, ContextType, RequireFields<QueryEmployeeInvitationPreviewArgs, 'token'>>;
  employeeInvitations?: Resolver<Array<ResolversTypes['EmployeeInvitation']>, ParentType, ContextType, Partial<QueryEmployeeInvitationsArgs>>;
  employeeSalesAnalytics?: Resolver<ResolversTypes['EmployeeSalesAnalytics'], ParentType, ContextType, RequireFields<QueryEmployeeSalesAnalyticsArgs, 'days' | 'eId'>>;
  employees?: Resolver<ResolversTypes['EmployeeMembersResponse'], ParentType, ContextType, Partial<QueryEmployeesArgs>>;
  evaluatePublishedRewardsChallenge?: Resolver<ResolversTypes['RewardsRuleSimulation'], ParentType, ContextType, RequireFields<QueryEvaluatePublishedRewardsChallengeArgs, 'endAt' | 'id' | 'startAt' | 'version'>>;
  expense?: Resolver<ResolversTypes['ExpensePayload'], ParentType, ContextType, RequireFields<QueryExpenseArgs, 'id'>>;
  expenseCategories?: Resolver<ResolversTypes['ExpenseCategoriesPayload'], ParentType, ContextType>;
  expenseSummary?: Resolver<ResolversTypes['ExpenseSummaryPayload'], ParentType, ContextType, RequireFields<QueryExpenseSummaryArgs, 'from' | 'to'>>;
  expenses?: Resolver<ResolversTypes['ExpensePagePayload'], ParentType, ContextType, Partial<QueryExpensesArgs>>;
  features?: Resolver<Maybe<Array<Maybe<ResolversTypes['Feature']>>>, ParentType, ContextType>;
  filterConfig?: Resolver<Maybe<ResolversTypes['FilterConfig']>, ParentType, ContextType, RequireFields<QueryFilterConfigArgs, 'id'>>;
  filterConfigs?: Resolver<Array<ResolversTypes['FilterConfig']>, ParentType, ContextType, Partial<QueryFilterConfigsArgs>>;
  findProductByBarcode?: Resolver<Maybe<ResolversTypes['FindProductByBarcodeResult']>, ParentType, ContextType, RequireFields<QueryFindProductByBarcodeArgs, 'ProBarCode'>>;
  generalLedger?: Resolver<ResolversTypes['GeneralLedger'], ParentType, ContextType, RequireFields<QueryGeneralLedgerArgs, 'accountId'>>;
  getAllAvailableProduct?: Resolver<Maybe<Array<Maybe<ResolversTypes['AvailableProduct']>>>, ParentType, ContextType, Partial<QueryGetAllAvailableProductArgs>>;
  getAllCatStore?: Resolver<Maybe<Array<Maybe<ResolversTypes['CatStore']>>>, ParentType, ContextType>;
  getAllCatStoreRecommended?: Resolver<Maybe<Array<Maybe<ResolversTypes['CatStore']>>>, ParentType, ContextType>;
  getAllCities?: Resolver<Maybe<Array<Maybe<ResolversTypes['City']>>>, ParentType, ContextType, RequireFields<QueryGetAllCitiesArgs, 'dId'>>;
  getAllClients?: Resolver<Maybe<ResolversTypes['ResponseClients']>, ParentType, ContextType, Partial<QueryGetAllClientsArgs>>;
  getAllDepartments?: Resolver<Maybe<Array<Maybe<ResolversTypes['Department']>>>, ParentType, ContextType, RequireFields<QueryGetAllDepartmentsArgs, 'cId'>>;
  getAllModules?: Resolver<Maybe<Array<Maybe<ResolversTypes['Module']>>>, ParentType, ContextType>;
  getAllOrderStatusTypes?: Resolver<Maybe<ResolversTypes['ResponseAllOrderStatusTypes']>, ParentType, ContextType>;
  getAllPaymentMethods?: Resolver<Maybe<Array<Maybe<ResolversTypes['PaymentMethod']>>>, ParentType, ContextType>;
  getAllSalesStore?: Resolver<Maybe<Array<Maybe<ResolversTypes['StoreOrders']>>>, ParentType, ContextType, Partial<QueryGetAllSalesStoreArgs>>;
  getAllShoppingCart?: Resolver<Maybe<Array<Maybe<ResolversTypes['ShoppingCart']>>>, ParentType, ContextType>;
  getAllStore?: Resolver<Maybe<Array<Maybe<ResolversTypes['Store']>>>, ParentType, ContextType, Partial<QueryGetAllStoreArgs>>;
  getAllTags?: Resolver<Maybe<ResolversTypes['ResponseAllTags']>, ParentType, ContextType, Partial<QueryGetAllTagsArgs>>;
  getAreas?: Resolver<Maybe<Array<Maybe<ResolversTypes['Area']>>>, ParentType, ContextType>;
  getAvailableReports?: Resolver<ResolversTypes['ReportCatalogResponse'], ParentType, ContextType>;
  getCashMovements?: Resolver<Array<ResolversTypes['CashMovementView']>, ParentType, ContextType, RequireFields<QueryGetCashMovementsArgs, 'after' | 'sessionId'>>;
  getCashRegisters?: Resolver<Array<ResolversTypes['CashRegisterView']>, ParentType, ContextType>;
  getCashSession?: Resolver<ResolversTypes['CashSessionView'], ParentType, ContextType, RequireFields<QueryGetCashSessionArgs, 'id'>>;
  getCashSessionReconciliation?: Resolver<ResolversTypes['CashSessionReconciliation'], ParentType, ContextType, RequireFields<QueryGetCashSessionReconciliationArgs, 'sessionId'>>;
  getCashSessions?: Resolver<Array<ResolversTypes['CashSessionView']>, ParentType, ContextType, Partial<QueryGetCashSessionsArgs>>;
  getCashUnlinkedSales?: Resolver<ResolversTypes['CashUnlinkedSales'], ParentType, ContextType, RequireFields<QueryGetCashUnlinkedSalesArgs, 'sessionId'>>;
  getCatProductsWithProduct?: Resolver<Maybe<ResolversTypes['customTotalAndCatProductsWithProduct']>, ParentType, ContextType, Partial<QueryGetCatProductsWithProductArgs>>;
  getCatProductsWithProductClient?: Resolver<Maybe<Array<Maybe<ResolversTypes['catProductsWithProduct']>>>, ParentType, ContextType, Partial<QueryGetCatProductsWithProductClientArgs>>;
  getCities?: Resolver<Maybe<Array<Maybe<ResolversTypes['City']>>>, ParentType, ContextType>;
  getConfiguration?: Resolver<Maybe<ResolversTypes['AppConfiguration']>, ParentType, ContextType, RequireFields<QueryGetConfigurationArgs, 'componentName' | 'key' | 'scope'>>;
  getConfigurationEvents?: Resolver<Array<ResolversTypes['ConfigurationEvent']>, ParentType, ContextType, RequireFields<QueryGetConfigurationEventsArgs, 'scope'>>;
  getConfigurations?: Resolver<Array<ResolversTypes['AppConfiguration']>, ParentType, ContextType, RequireFields<QueryGetConfigurationsArgs, 'scope'>>;
  getCurrentCashSession?: Resolver<Maybe<ResolversTypes['CashSessionView']>, ParentType, ContextType, RequireFields<QueryGetCurrentCashSessionArgs, 'registerId'>>;
  getDashboardMetricCatalog?: Resolver<Array<ResolversTypes['DashboardMetricDefinition']>, ParentType, ContextType>;
  getDashboardProfitability?: Resolver<ResolversTypes['DashboardProfitability'], ParentType, ContextType, RequireFields<QueryGetDashboardProfitabilityArgs, 'dimension'>>;
  getDashboardRecentOrders?: Resolver<ResolversTypes['DashboardRecentOrdersPage'], ParentType, ContextType, Partial<QueryGetDashboardRecentOrdersArgs>>;
  getDashboardSalesByCategory?: Resolver<ResolversTypes['DashboardSalesByCategory'], ParentType, ContextType, Partial<QueryGetDashboardSalesByCategoryArgs>>;
  getDashboardSalesTrend?: Resolver<ResolversTypes['DashboardSalesTrend'], ParentType, ContextType, Partial<QueryGetDashboardSalesTrendArgs>>;
  getDashboardSummary?: Resolver<ResolversTypes['DashboardSummary'], ParentType, ContextType, Partial<QueryGetDashboardSummaryArgs>>;
  getDashboardTopProducts?: Resolver<Array<ResolversTypes['DashboardTopProduct']>, ParentType, ContextType, Partial<QueryGetDashboardTopProductsArgs>>;
  getDeliveryMethods?: Resolver<Array<ResolversTypes['DeliveryMethod']>, ParentType, ContextType, RequireFields<QueryGetDeliveryMethodsArgs, 'includeInactive'>>;
  getDeviceUser?: Resolver<Maybe<ResolversTypes['DeviceUser']>, ParentType, ContextType, Partial<QueryGetDeviceUserArgs>>;
  getDeviceUsers?: Resolver<Maybe<Array<Maybe<ResolversTypes['DeviceUser']>>>, ParentType, ContextType, Partial<QueryGetDeviceUsersArgs>>;
  getFinancialActivity?: Resolver<Array<ResolversTypes['FinancialActivityItem']>, ParentType, ContextType, Partial<QueryGetFinancialActivityArgs>>;
  getFinancialPaymentMethods?: Resolver<Array<ResolversTypes['CashPaymentMethodView']>, ParentType, ContextType>;
  getLocalBackendIp?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  getManagedUnitsInStock?: Resolver<Maybe<ResolversTypes['ResponseManagedUnitsInStock']>, ParentType, ContextType, Partial<QueryGetManagedUnitsInStockArgs>>;
  getMinPrice?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType, Partial<QueryGetMinPriceArgs>>;
  getOneCatStore?: Resolver<Maybe<ResolversTypes['CatStore']>, ParentType, ContextType, Partial<QueryGetOneCatStoreArgs>>;
  getOneClients?: Resolver<Maybe<ResolversTypes['Clients']>, ParentType, ContextType, Partial<QueryGetOneClientsArgs>>;
  getOneCountry?: Resolver<Maybe<ResolversTypes['Country']>, ParentType, ContextType, Partial<QueryGetOneCountryArgs>>;
  getOneDepartment?: Resolver<Maybe<ResolversTypes['Department']>, ParentType, ContextType, Partial<QueryGetOneDepartmentArgs>>;
  getOneSalesStore?: Resolver<Maybe<ResolversTypes['ResponseSalesStore']>, ParentType, ContextType, Partial<QueryGetOneSalesStoreArgs>>;
  getOneStoreSchedules?: Resolver<Maybe<ResolversTypes['StoreSchedule']>, ParentType, ContextType, Partial<QueryGetOneStoreSchedulesArgs>>;
  getOneTags?: Resolver<Maybe<ResolversTypes['TagsProduct']>, ParentType, ContextType, Partial<QueryGetOneTagsArgs>>;
  getOrderBoardColumns?: Resolver<Array<ResolversTypes['OrderBoardColumn']>, ParentType, ContextType>;
  getOrderBoardHistory?: Resolver<ResolversTypes['OrderBoardHistoryPayload'], ParentType, ContextType, RequireFields<QueryGetOrderBoardHistoryArgs, 'pCodeRef' | 'page' | 'pageSize'>>;
  getOrderNotes?: Resolver<ResolversTypes['OrderNotesPayload'], ParentType, ContextType, RequireFields<QueryGetOrderNotesArgs, 'pCodeRef'>>;
  getOrderStatusTypeById?: Resolver<Maybe<ResolversTypes['OrderStatusType']>, ParentType, ContextType, RequireFields<QueryGetOrderStatusTypeByIdArgs, 'idStatus'>>;
  getOrderWorkflow?: Resolver<ResolversTypes['OrderWorkflow'], ParentType, ContextType>;
  getPaymentMethod?: Resolver<Maybe<ResolversTypes['PaymentMethod']>, ParentType, ContextType, RequireFields<QueryGetPaymentMethodArgs, 'payId'>>;
  getPendingSaleRefunds?: Resolver<Array<ResolversTypes['PendingSaleRefund']>, ParentType, ContextType, Partial<QueryGetPendingSaleRefundsArgs>>;
  getPreviousCashFloat?: Resolver<Maybe<ResolversTypes['PreviousCashFloat']>, ParentType, ContextType, RequireFields<QueryGetPreviousCashFloatArgs, 'registerId'>>;
  getProductFoods?: Resolver<Maybe<Array<Maybe<ResolversTypes['ProductFood']>>>, ParentType, ContextType>;
  getProductProfitability?: Resolver<Maybe<ResolversTypes['ProductProfitability']>, ParentType, ContextType, RequireFields<QueryGetProductProfitabilityArgs, 'productId'>>;
  getProductProfitabilityTrend?: Resolver<Array<ResolversTypes['ProductProfitabilityTrendPoint']>, ParentType, ContextType, RequireFields<QueryGetProductProfitabilityTrendArgs, 'productId'>>;
  getProductSalesByMonth?: Resolver<ResolversTypes['ProductSalesByMonth'], ParentType, ContextType, RequireFields<QueryGetProductSalesByMonthArgs, 'productId'>>;
  getRecentReportRequests?: Resolver<ResolversTypes['ReportJobListResponse'], ParentType, ContextType, Partial<QueryGetRecentReportRequestsArgs>>;
  getRefundCashOptions?: Resolver<Array<ResolversTypes['RefundCashOption']>, ParentType, ContextType, RequireFields<QueryGetRefundCashOptionsArgs, 'saleReference' | 'scope'>>;
  getRefundSettlementLedger?: Resolver<ResolversTypes['RefundSettlementLedger'], ParentType, ContextType, RequireFields<QueryGetRefundSettlementLedgerArgs, 'from' | 'to'>>;
  getReportJobStatus?: Resolver<ResolversTypes['ReportJobResponse'], ParentType, ContextType, RequireFields<QueryGetReportJobStatusArgs, 'jobId'>>;
  getResolvedConfiguration?: Resolver<Maybe<ResolversTypes['ResolvedConfiguration']>, ParentType, ContextType, RequireFields<QueryGetResolvedConfigurationArgs, 'componentName' | 'key'>>;
  getRole?: Resolver<ResolversTypes['Roles'], ParentType, ContextType, Partial<QueryGetRoleArgs>>;
  getRoles?: Resolver<Maybe<ResolversTypes['ResponseRoles']>, ParentType, ContextType, RequireFields<QueryGetRolesArgs, 'includeInactive'>>;
  getSaleCancellation?: Resolver<ResolversTypes['SaleCancellationView'], ParentType, ContextType, RequireFields<QueryGetSaleCancellationArgs, 'saleReference'>>;
  getSaleCancellationFollowUps?: Resolver<Array<ResolversTypes['SaleCancellationFollowUp']>, ParentType, ContextType, Partial<QueryGetSaleCancellationFollowUpsArgs>>;
  getSaleCancellationLedger?: Resolver<ResolversTypes['RefundSettlementLedger'], ParentType, ContextType, RequireFields<QueryGetSaleCancellationLedgerArgs, 'from' | 'to'>>;
  getSaleDelivery?: Resolver<Maybe<ResolversTypes['SaleDelivery']>, ParentType, ContextType, RequireFields<QueryGetSaleDeliveryArgs, 'saleReference'>>;
  getSalePaymentEvidence?: Resolver<Array<ResolversTypes['SalePaymentEvidence']>, ParentType, ContextType, RequireFields<QueryGetSalePaymentEvidenceArgs, 'saleReference'>>;
  getSaleRefundAccounting?: Resolver<ResolversTypes['SaleRefundAccounting'], ParentType, ContextType, RequireFields<QueryGetSaleRefundAccountingArgs, 'saleReference'>>;
  getSaleRefundByKey?: Resolver<Maybe<ResolversTypes['SaleRefundView']>, ParentType, ContextType, RequireFields<QueryGetSaleRefundByKeyArgs, 'idempotencyKey' | 'saleReference'>>;
  getSaleRefundKardexAudit?: Resolver<ResolversTypes['SaleRefundKardexAudit'], ParentType, ContextType, RequireFields<QueryGetSaleRefundKardexAuditArgs, 'refundId'>>;
  getSaleRefundPreview?: Resolver<ResolversTypes['SaleRefundPreview'], ParentType, ContextType, RequireFields<QueryGetSaleRefundPreviewArgs, 'saleReference'>>;
  getSaleRefunds?: Resolver<Array<ResolversTypes['SaleRefundView']>, ParentType, ContextType, RequireFields<QueryGetSaleRefundsArgs, 'saleReference'>>;
  getSalesAmountToday?: Resolver<ResolversTypes['SalesAmountTodayResponse'], ParentType, ContextType>;
  getSalesIndicators?: Resolver<ResolversTypes['SalesIndicators'], ParentType, ContextType, Partial<QueryGetSalesIndicatorsArgs>>;
  getSalesReconciliation?: Resolver<ResolversTypes['SalesReconciliationReport'], ParentType, ContextType, RequireFields<QueryGetSalesReconciliationArgs, 'channel' | 'from' | 'to'>>;
  getSalesStoreBoard?: Resolver<Maybe<ResolversTypes['SalesBoard']>, ParentType, ContextType, RequireFields<QueryGetSalesStoreBoardArgs, 'fromDate' | 'pages' | 'toDate'>>;
  getSessionPaymentPolicy?: Resolver<ResolversTypes['CashSessionPaymentPolicy'], ParentType, ContextType, RequireFields<QueryGetSessionPaymentPolicyArgs, 'sessionId'>>;
  getStockMovementWeeklyComparison?: Resolver<Maybe<Array<Maybe<ResolversTypes['WeeklyStockChange']>>>, ParentType, ContextType>;
  getStockMovementsByDay?: Resolver<Array<ResolversTypes['StockMovementSummary']>, ParentType, ContextType, Partial<QueryGetStockMovementsByDayArgs>>;
  getStore?: Resolver<Maybe<ResolversTypes['Store']>, ParentType, ContextType, Partial<QueryGetStoreArgs>>;
  getStoreSchedules?: Resolver<Maybe<Array<Maybe<ResolversTypes['StoreSchedule']>>>, ParentType, ContextType, Partial<QueryGetStoreSchedulesArgs>>;
  getTodaySales?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  getTopProductsMovements?: Resolver<Maybe<Array<Maybe<ResolversTypes['ProductMovement']>>>, ParentType, ContextType>;
  getTotalProductsInStock?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  getTotalProductsSold?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  getTotalSalesSold?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  getUnprofitableProducts?: Resolver<ResolversTypes['UnprofitableProducts'], ParentType, ContextType, Partial<QueryGetUnprofitableProductsArgs>>;
  getUser?: Resolver<Maybe<ResolversTypes['User']>, ParentType, ContextType, Partial<QueryGetUserArgs>>;
  getUserByEmail?: Resolver<Maybe<ResolversTypes['User']>, ParentType, ContextType, RequireFields<QueryGetUserByEmailArgs, 'email'>>;
  getcatProducts?: Resolver<Maybe<Array<Maybe<ResolversTypes['catProducts']>>>, ParentType, ContextType>;
  goodsReceipt?: Resolver<ResolversTypes['GoodsReceiptPayload'], ParentType, ContextType, RequireFields<QueryGoodsReceiptArgs, 'id'>>;
  goodsReceiptMovements?: Resolver<ResolversTypes['GoodsReceiptMovementsPayload'], ParentType, ContextType, RequireFields<QueryGoodsReceiptMovementsArgs, 'id'>>;
  goodsReceipts?: Resolver<ResolversTypes['GoodsReceiptsPayload'], ParentType, ContextType, Partial<QueryGoodsReceiptsArgs>>;
  goodsReceiptsSummary?: Resolver<ResolversTypes['GoodsReceiptsSummaryPayload'], ParentType, ContextType, Partial<QueryGoodsReceiptsSummaryArgs>>;
  inventoryCommitmentLocator?: Resolver<ResolversTypes['InventoryCommitmentLocator'], ParentType, ContextType, RequireFields<QueryInventoryCommitmentLocatorArgs, 'unitId' | 'unitType'>>;
  inventoryCommitments?: Resolver<Array<ResolversTypes['InventoryCommitment']>, ParentType, ContextType, RequireFields<QueryInventoryCommitmentsArgs, 'unitId' | 'unitType'>>;
  inventoryEntryContext?: Resolver<Maybe<ResolversTypes['InventoryEntryContext']>, ParentType, ContextType, RequireFields<QueryInventoryEntryContextArgs, 'unitId'>>;
  inventoryValuations?: Resolver<ResolversTypes['InventoryValuationsPayload'], ParentType, ContextType, RequireFields<QueryInventoryValuationsArgs, 'units'>>;
  journalEntries?: Resolver<Array<ResolversTypes['JournalEntry']>, ParentType, ContextType, Partial<QueryJournalEntriesArgs>>;
  journalEntry?: Resolver<Maybe<ResolversTypes['JournalEntry']>, ParentType, ContextType, RequireFields<QueryJournalEntryArgs, 'id'>>;
  licenseCheckoutAttempt?: Resolver<ResolversTypes['LicenseCheckoutAttempt'], ParentType, ContextType, RequireFields<QueryLicenseCheckoutAttemptArgs, 'attemptId'>>;
  licensePlans?: Resolver<Array<ResolversTypes['LicensePlanPrice']>, ParentType, ContextType>;
  licenseStatus?: Resolver<ResolversTypes['LicenseStatus'], ParentType, ContextType>;
  mainComputer?: Resolver<ResolversTypes['MainComputer'], ParentType, ContextType>;
  module?: Resolver<Maybe<ResolversTypes['Module']>, ParentType, ContextType>;
  modules?: Resolver<Maybe<Array<Maybe<ResolversTypes['Module']>>>, ParentType, ContextType>;
  moneyAlerts?: Resolver<Array<ResolversTypes['MoneyAlert']>, ParentType, ContextType, Partial<QueryMoneyAlertsArgs>>;
  myAccess?: Resolver<Maybe<ResolversTypes['MyAccess']>, ParentType, ContextType>;
  myAccessStatus?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  myPendingInvitations?: Resolver<Array<ResolversTypes['MyPendingInvitation']>, ParentType, ContextType>;
  myPendingInvitationsPage?: Resolver<ResolversTypes['MyPendingInvitationsPage'], ParentType, ContextType, Partial<QueryMyPendingInvitationsPageArgs>>;
  myStores?: Resolver<Array<ResolversTypes['MyStore']>, ParentType, ContextType>;
  pairedDevices?: Resolver<Array<ResolversTypes['PairedDevice']>, ParentType, ContextType>;
  pendingReceiptLines?: Resolver<ResolversTypes['PendingReceiptLinesPayload'], ParentType, ContextType, RequireFields<QueryPendingReceiptLinesArgs, 'thirdPartyId'>>;
  pendingSales?: Resolver<Array<ResolversTypes['PendingSale']>, ParentType, ContextType, Partial<QueryPendingSalesArgs>>;
  permissionCatalog?: Resolver<ResolversTypes['PermissionCatalog'], ParentType, ContextType>;
  previewReceiptTicket?: Resolver<ResolversTypes['ReceiptTicketPreview'], ParentType, ContextType, Partial<QueryPreviewReceiptTicketArgs>>;
  previewRewardsProgram?: Resolver<ResolversTypes['RewardsProgramPreview'], ParentType, ContextType, RequireFields<QueryPreviewRewardsProgramArgs, 'definitionJson'>>;
  printerOverview?: Resolver<ResolversTypes['PrinterOverview'], ParentType, ContextType>;
  productDisableImpact?: Resolver<ResolversTypes['ProductDisableImpact'], ParentType, ContextType, RequireFields<QueryProductDisableImpactArgs, 'pId'>>;
  productFoods?: Resolver<Maybe<Array<Maybe<ResolversTypes['ProductFood']>>>, ParentType, ContextType>;
  productFoodsAll?: Resolver<Maybe<ResolversTypes['ProductFoodsResultAll']>, ParentType, ContextType, Partial<QueryProductFoodsAllArgs>>;
  productFoodsLogis?: Resolver<Maybe<Array<Maybe<ResolversTypes['ProductFood']>>>, ParentType, ContextType, Partial<QueryProductFoodsLogisArgs>>;
  productFoodsOne?: Resolver<Maybe<ResolversTypes['ProductFood']>, ParentType, ContextType, Partial<QueryProductFoodsOneArgs>>;
  productImport?: Resolver<ResolversTypes['ProductImportJobPayload'], ParentType, ContextType, RequireFields<QueryProductImportArgs, 'id'>>;
  productImportFailedRows?: Resolver<ResolversTypes['ProductImportFile'], ParentType, ContextType, RequireFields<QueryProductImportFailedRowsArgs, 'jobId'>>;
  productImportReportFile?: Resolver<ResolversTypes['ProductImportFile'], ParentType, ContextType, RequireFields<QueryProductImportReportFileArgs, 'jobId'>>;
  productImportRows?: Resolver<ResolversTypes['ProductImportRowPage'], ParentType, ContextType, RequireFields<QueryProductImportRowsArgs, 'jobId'>>;
  productImportTemplate?: Resolver<ResolversTypes['ProductImportFile'], ParentType, ContextType, RequireFields<QueryProductImportTemplateArgs, 'format'>>;
  productImports?: Resolver<ResolversTypes['ProductImportJobPage'], ParentType, ContextType, Partial<QueryProductImportsArgs>>;
  productInventorySummary?: Resolver<ResolversTypes['ProductInventorySummary'], ParentType, ContextType, Partial<QueryProductInventorySummaryArgs>>;
  productRecipe?: Resolver<Maybe<ResolversTypes['Recipe']>, ParentType, ContextType, RequireFields<QueryProductRecipeArgs, 'productId'>>;
  productStockMovements?: Resolver<Array<ResolversTypes['ProductStockMovement']>, ParentType, ContextType, RequireFields<QueryProductStockMovementsArgs, 'pId'>>;
  productStockMovementsByMonth?: Resolver<Array<ResolversTypes['ProductStockMovementsMonth']>, ParentType, ContextType, RequireFields<QueryProductStockMovementsByMonthArgs, 'pId'>>;
  productTaxChanges?: Resolver<ResolversTypes['ProductTaxChangePage'], ParentType, ContextType, RequireFields<QueryProductTaxChangesArgs, 'pId'>>;
  profitAndLoss?: Resolver<ResolversTypes['ProfitAndLoss'], ParentType, ContextType, RequireFields<QueryProfitAndLossArgs, 'from' | 'to'>>;
  purchaseOrder?: Resolver<ResolversTypes['PurchaseOrderPayload'], ParentType, ContextType, RequireFields<QueryPurchaseOrderArgs, 'id'>>;
  purchaseOrderSummary?: Resolver<ResolversTypes['PurchaseOrderSummaryPayload'], ParentType, ContextType, Partial<QueryPurchaseOrderSummaryArgs>>;
  purchaseOrders?: Resolver<ResolversTypes['PurchaseOrderPage'], ParentType, ContextType, Partial<QueryPurchaseOrdersArgs>>;
  purchaseTrend?: Resolver<ResolversTypes['PurchaseTrendPayload'], ParentType, ContextType, RequireFields<QueryPurchaseTrendArgs, 'from' | 'to'>>;
  quoteSaleDelivery?: Resolver<ResolversTypes['DeliveryQuote'], ParentType, ContextType, RequireFields<QueryQuoteSaleDeliveryArgs, 'input'>>;
  quoteSaleRefund?: Resolver<ResolversTypes['SaleRefundQuote'], ParentType, ContextType, RequireFields<QueryQuoteSaleRefundArgs, 'input'>>;
  quoteSaleRefundCash?: Resolver<ResolversTypes['SaleRefundCashQuote'], ParentType, ContextType, RequireFields<QueryQuoteSaleRefundCashArgs, 'input'>>;
  rewardsCampaignOperations?: Resolver<ResolversTypes['RewardsCampaignOperations'], ParentType, ContextType>;
  rewardsChallengeProgress?: Resolver<Maybe<ResolversTypes['RewardsChallengeProgress']>, ParentType, ContextType, RequireFields<QueryRewardsChallengeProgressArgs, 'id' | 'month'>>;
  rewardsChallengeVersions?: Resolver<Array<ResolversTypes['RewardsChallengeVersion']>, ParentType, ContextType, RequireFields<QueryRewardsChallengeVersionsArgs, 'id'>>;
  rewardsChallenges?: Resolver<Array<ResolversTypes['RewardsChallenge']>, ParentType, ContextType>;
  rewardsCoinBalance?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  rewardsCoinGrants?: Resolver<Array<ResolversTypes['RewardsCoinGrant']>, ParentType, ContextType>;
  rewardsCoinHistory?: Resolver<Array<ResolversTypes['RewardsCoinEntry']>, ParentType, ContextType>;
  rewardsFeatureAccess?: Resolver<ResolversTypes['RewardsFeatureAccessState'], ParentType, ContextType>;
  rewardsMerchantLevel?: Resolver<ResolversTypes['RewardsMerchantLevel'], ParentType, ContextType>;
  rewardsProfile?: Resolver<ResolversTypes['RewardsProfile'], ParentType, ContextType>;
  rewardsProgramDraft?: Resolver<ResolversTypes['RewardsProgramDraft'], ParentType, ContextType>;
  rewardsRedemptionCatalog?: Resolver<Array<ResolversTypes['RewardsCatalogItem']>, ParentType, ContextType>;
  rewardsRedemptions?: Resolver<Array<ResolversTypes['RewardsRedemption']>, ParentType, ContextType>;
  rewardsSyncInstallations?: Resolver<Array<ResolversTypes['RewardsSyncInstallation']>, ParentType, ContextType>;
  rewardsWalletAccess?: Resolver<ResolversTypes['RewardsWalletAccess'], ParentType, ContextType>;
  rewardsXpBalance?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  rewardsXpHistory?: Resolver<Array<ResolversTypes['RewardsXpEntry']>, ParentType, ContextType, RequireFields<QueryRewardsXpHistoryArgs, 'limit'>>;
  road?: Resolver<Maybe<Array<Maybe<ResolversTypes['Road']>>>, ParentType, ContextType>;
  searchMunicipalities?: Resolver<Array<ResolversTypes['Municipality']>, ParentType, ContextType, Partial<QuerySearchMunicipalitiesArgs>>;
  simulateRewardsSalesRule?: Resolver<ResolversTypes['RewardsRuleSimulation'], ParentType, ContextType, RequireFields<QuerySimulateRewardsSalesRuleArgs, 'endAt' | 'ruleJson' | 'startAt'>>;
  stockReconciliation?: Resolver<Array<ResolversTypes['StockReconciliationRow']>, ParentType, ContextType>;
  storeLegalProfile?: Resolver<Maybe<ResolversTypes['StoreLegalProfileView']>, ParentType, ContextType>;
  storeSetupStatus?: Resolver<ResolversTypes['StoreSetupStatus'], ParentType, ContextType>;
  storeTables?: Resolver<Maybe<Array<Maybe<ResolversTypes['StoreTable']>>>, ParentType, ContextType>;
  storeTaxProfile?: Resolver<Maybe<ResolversTypes['StoreTaxProfile']>, ParentType, ContextType>;
  storeWhatsappContacts?: Resolver<ResolversTypes['WhatsappContactsResult'], ParentType, ContextType>;
  subModule?: Resolver<Maybe<ResolversTypes['SubModule']>, ParentType, ContextType>;
  subModules?: Resolver<Maybe<Array<Maybe<ResolversTypes['SubModule']>>>, ParentType, ContextType>;
  supplierCreditNotes?: Resolver<ResolversTypes['SupplierCreditNotesPayload'], ParentType, ContextType, RequireFields<QuerySupplierCreditNotesArgs, 'invoiceId'>>;
  supplierInvoice?: Resolver<ResolversTypes['SupplierInvoicePayload'], ParentType, ContextType, RequireFields<QuerySupplierInvoiceArgs, 'id'>>;
  supplierInvoiceSummary?: Resolver<ResolversTypes['SupplierInvoiceSummaryPayload'], ParentType, ContextType, Partial<QuerySupplierInvoiceSummaryArgs>>;
  supplierInvoiceTaxPreview?: Resolver<ResolversTypes['SupplierInvoiceTaxPreviewPayload'], ParentType, ContextType, RequireFields<QuerySupplierInvoiceTaxPreviewArgs, 'input'>>;
  supplierInvoices?: Resolver<ResolversTypes['SupplierInvoicesPayload'], ParentType, ContextType, Partial<QuerySupplierInvoicesArgs>>;
  supplierPayables?: Resolver<ResolversTypes['SupplierPayablesPayload'], ParentType, ContextType, Partial<QuerySupplierPayablesArgs>>;
  supplierPayments?: Resolver<ResolversTypes['SupplierPaymentsPayload'], ParentType, ContextType, Partial<QuerySupplierPaymentsArgs>>;
  supplierProductCandidates?: Resolver<ResolversTypes['SupplierProductCandidatePage'], ParentType, ContextType, RequireFields<QuerySupplierProductCandidatesArgs, 'search' | 'thirdPartyId'>>;
  supplierProductCounts?: Resolver<ResolversTypes['SupplierProductCountList'], ParentType, ContextType, RequireFields<QuerySupplierProductCountsArgs, 'thirdPartyIds'>>;
  supplierProducts?: Resolver<ResolversTypes['SupplierProductList'], ParentType, ContextType, Partial<QuerySupplierProductsArgs>>;
  tableFloor?: Resolver<Array<ResolversTypes['FloorTable']>, ParentType, ContextType>;
  tableSession?: Resolver<Maybe<ResolversTypes['TableSession']>, ParentType, ContextType, RequireFields<QueryTableSessionArgs, 'sessionId'>>;
  tableSessionAssignees?: Resolver<Array<ResolversTypes['TableAssignee']>, ParentType, ContextType>;
  tableSessionHistory?: Resolver<Array<ResolversTypes['TableSession']>, ParentType, ContextType, Partial<QueryTableSessionHistoryArgs>>;
  taxCategories?: Resolver<Array<ResolversTypes['TaxCategory']>, ParentType, ContextType>;
  taxProfileImpact?: Resolver<ResolversTypes['TaxProfileImpact'], ParentType, ContextType, RequireFields<QueryTaxProfileImpactArgs, 'change'>>;
  taxReport?: Resolver<ResolversTypes['TaxReport'], ParentType, ContextType, RequireFields<QueryTaxReportArgs, 'from' | 'to'>>;
  thirdParties?: Resolver<ResolversTypes['ThirdPartyPage'], ParentType, ContextType, Partial<QueryThirdPartiesArgs>>;
  thirdParty?: Resolver<ResolversTypes['ThirdPartyPayload'], ParentType, ContextType, RequireFields<QueryThirdPartyArgs, 'id'>>;
  thirdPartyTaxProfiles?: Resolver<ResolversTypes['ThirdPartyProfilesPayload'], ParentType, ContextType, RequireFields<QueryThirdPartyTaxProfilesArgs, 'thirdPartyId'>>;
  totalSales?: Resolver<ResolversTypes['TotalSalesResult'], ParentType, ContextType>;
  trialBalance?: Resolver<ResolversTypes['TrialBalance'], ParentType, ContextType, Partial<QueryTrialBalanceArgs>>;
  typeFeatures?: Resolver<Maybe<Array<Maybe<ResolversTypes['TypeFeature']>>>, ParentType, ContextType>;
  unclassifiedProducts?: Resolver<ResolversTypes['UnclassifiedProductsPage'], ParentType, ContextType, Partial<QueryUnclassifiedProductsArgs>>;
  whatsappRecipients?: Resolver<ResolversTypes['WhatsappRecipientsResult'], ParentType, ContextType, RequireFields<QueryWhatsappRecipientsArgs, 'source'>>;
  whatsappSenders?: Resolver<Array<ResolversTypes['WhatsappSender']>, ParentType, ContextType>;
  whatsappSession?: Resolver<ResolversTypes['WhatsappSender'], ParentType, ContextType, RequireFields<QueryWhatsappSessionArgs, 'id'>>;
};

export type ReceiptPreviewLineResolvers<ContextType = any, ParentType extends ResolversParentTypes['ReceiptPreviewLine'] = ResolversParentTypes['ReceiptPreviewLine']> = {
  alignment?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  bold?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  doubleHeight?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  image?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  imageWidthDots?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  kind?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  lines?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  text?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
};

export type ReceiptTemplateSettingsResolvers<ContextType = any, ParentType extends ResolversParentTypes['ReceiptTemplateSettings'] = ResolversParentTypes['ReceiptTemplateSettings']> = {
  receiptCopies?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  receiptDensity?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  receiptDivider?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  receiptFooter?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  receiptHeader?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  receiptPaperSize?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  receiptShowClient?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  receiptShowLogo?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  receiptShowQr?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  receiptShowUnitPrice?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type ReceiptTicketPreviewResolvers<ContextType = any, ParentType extends ResolversParentTypes['ReceiptTicketPreview'] = ResolversParentTypes['ReceiptTicketPreview']> = {
  lines?: Resolver<Array<ResolversTypes['ReceiptPreviewLine']>, ParentType, ContextType>;
  settings?: Resolver<ResolversTypes['ReceiptTemplateSettings'], ParentType, ContextType>;
  width?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type RecipeResolvers<ContextType = any, ParentType extends ResolversParentTypes['Recipe'] = ResolversParentTypes['Recipe']> = {
  complete?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  cost?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  createdAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  lines?: Resolver<Array<ResolversTypes['RecipeLine']>, ParentType, ContextType>;
  productId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  version?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type RecipeLineResolvers<ContextType = any, ParentType extends ResolversParentTypes['RecipeLine'] = ResolversParentTypes['RecipeLine']> = {
  cost?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  ingredientId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  ingredientName?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  qty?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  unitCost?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
};

export type RecipePayloadResolvers<ContextType = any, ParentType extends ResolversParentTypes['RecipePayload'] = ResolversParentTypes['RecipePayload']> = {
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  recipe?: Resolver<Maybe<ResolversTypes['Recipe']>, ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type ReconciliationCalculatedResolvers<ContextType = any, ParentType extends ResolversParentTypes['ReconciliationCalculated'] = ResolversParentTypes['ReconciliationCalculated']> = {
  courtesy?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  discount?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  extras?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  gross?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  net?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  payable?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
};

export type ReconciliationGroupResolvers<ContextType = any, ParentType extends ResolversParentTypes['ReconciliationGroup'] = ResolversParentTypes['ReconciliationGroup']> = {
  absoluteDelta?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  classifiedCheckoutTotal?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  classifiedCustomerTotal?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  classifiedDeliveryRevenue?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  classifiedExternalCharge?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  classifiedMerchandiseNet?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  classifiedMerchantCost?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  classifiedMerchantRevenue?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  classifiedSales?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  classifiedThirdPartyPayable?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  classifiedTip?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  compared?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  comparedRecorded?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  delta?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  expected?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  headerCount?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  key?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  knownCostSales?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  label?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  matched?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  mismatch?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  overRecorded?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  paymentWarnings?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  recordedCount?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  recordedDelivery?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  recordedDiscount?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  recordedGross?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  recordedNet?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  recordedPayable?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  recordedTip?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  sales?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  unclassifiedRecordedCount?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  unclassifiedRecordedPayable?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  unclassifiedSales?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  underRecorded?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  unverifiable?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type ReconciliationPaymentAuditResolvers<ContextType = any, ParentType extends ResolversParentTypes['ReconciliationPaymentAudit'] = ResolversParentTypes['ReconciliationPaymentAudit']> = {
  appliedMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  cashPostingVerification?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  confirmed?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  differenceMinor?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  issues?: Resolver<Array<ResolversTypes['String']>, ParentType, ContextType>;
  paymentVerification?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  postingIssues?: Resolver<Array<ResolversTypes['String']>, ParentType, ContextType>;
  refundMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  refundPhysicalMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  roundingMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  settledMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type ReconciliationRecordedResolvers<ContextType = any, ParentType extends ResolversParentTypes['ReconciliationRecorded'] = ResolversParentTypes['ReconciliationRecorded']> = {
  change?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  delivery?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  discount?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  gross?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  net?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  payable?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  tip?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
};

export type ReconciliationRowResolvers<ContextType = any, ParentType extends ResolversParentTypes['ReconciliationRow'] = ResolversParentTypes['ReconciliationRow']> = {
  calculated?: Resolver<Maybe<ResolversTypes['ReconciliationCalculated']>, ParentType, ContextType>;
  comparisonTrusted?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  createdAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  day?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  deliveryIssues?: Resolver<Array<ResolversTypes['String']>, ParentType, ContextType>;
  deliveryVerified?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  delta?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  issues?: Resolver<Array<ResolversTypes['String']>, ParentType, ContextType>;
  payId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  paymentAudit?: Resolver<ResolversTypes['ReconciliationPaymentAudit'], ParentType, ContextType>;
  paymentIssues?: Resolver<Array<ResolversTypes['String']>, ParentType, ContextType>;
  paymentKind?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  paymentName?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  recorded?: Resolver<ResolversTypes['ReconciliationRecorded'], ParentType, ContextType>;
  reference?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  settlement?: Resolver<Maybe<ResolversTypes['ReconciliationSettlement']>, ParentType, ContextType>;
  status?: Resolver<ResolversTypes['ReconciliationStatus'], ParentType, ContextType>;
};

export type ReconciliationSettlementResolvers<ContextType = any, ParentType extends ResolversParentTypes['ReconciliationSettlement'] = ResolversParentTypes['ReconciliationSettlement']> = {
  checkoutTotal?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  classification?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  currency?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  customerFee?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  customerTotal?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  deliveryRevenue?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  externalCharge?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  merchandiseNet?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  merchantCost?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  merchantRevenue?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  mode?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  policyVersion?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  posCharge?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  thirdPartyPayable?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  tip?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type ReconciliationSummaryResolvers<ContextType = any, ParentType extends ResolversParentTypes['ReconciliationSummary'] = ResolversParentTypes['ReconciliationSummary']> = {
  absoluteDelta?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  classifiedCheckoutTotal?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  classifiedCustomerTotal?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  classifiedDeliveryRevenue?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  classifiedExternalCharge?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  classifiedMerchandiseNet?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  classifiedMerchantCost?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  classifiedMerchantRevenue?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  classifiedSales?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  classifiedThirdPartyPayable?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  classifiedTip?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  compared?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  comparedRecorded?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  delta?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  expected?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  headerCount?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  knownCostSales?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  matched?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  mismatch?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  overRecorded?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  paymentWarnings?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  recordedCount?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  recordedDelivery?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  recordedDiscount?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  recordedGross?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  recordedNet?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  recordedPayable?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  recordedTip?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  sales?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  unclassifiedRecordedCount?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  unclassifiedRecordedPayable?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  unclassifiedSales?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  underRecorded?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  unverifiable?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type RedeemEmployeeAccessResponseResolvers<ContextType = any, ParentType extends ResolversParentTypes['RedeemEmployeeAccessResponse'] = ResolversParentTypes['RedeemEmployeeAccessResponse']> = {
  expiresAt?: Resolver<ResolversTypes['DateTime'], ParentType, ContextType>;
  hasPassword?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  idStore?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  passwordSetupToken?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  storeName?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  token?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  user?: Resolver<ResolversTypes['EmployeeAccessUser'], ParentType, ContextType>;
};

export type RefundCashOptionResolvers<ContextType = any, ParentType extends ResolversParentTypes['RefundCashOption'] = ResolversParentTypes['RefundCashOption']> = {
  balanceAfterMinor?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  cashMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  eligible?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  expectedBalanceMinor?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  reason?: Resolver<Maybe<ResolversTypes['RefundCashIneligibleReason']>, ParentType, ContextType>;
  registerId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  registerName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  sessionId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  sufficient?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
};

export type RefundSettlementAuditResolvers<ContextType = any, ParentType extends ResolversParentTypes['RefundSettlementAudit'] = ResolversParentTypes['RefundSettlementAudit']> = {
  accountingVerified?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  amountMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  confirmedAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  issues?: Resolver<Array<ResolversTypes['String']>, ParentType, ContextType>;
  paymentId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  paymentKind?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  providerVerified?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  refundId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  requestedAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  saleId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  saleReference?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type RefundSettlementLedgerResolvers<ContextType = any, ParentType extends ResolversParentTypes['RefundSettlementLedger'] = ResolversParentTypes['RefundSettlementLedger']> = {
  currency?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  from?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  rows?: Resolver<Array<ResolversTypes['RefundSettlementAudit']>, ParentType, ContextType>;
  summary?: Resolver<ResolversTypes['RefundSettlementSummary'], ParentType, ContextType>;
  timezone?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  to?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type RefundSettlementSummaryResolvers<ContextType = any, ParentType extends ResolversParentTypes['RefundSettlementSummary'] = ResolversParentTypes['RefundSettlementSummary']> = {
  confirmedCount?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  confirmedVerifiedMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  excludedUnverifiedMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  unverifiedCount?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type RegisterBannerResponseResolvers<ContextType = any, ParentType extends ResolversParentTypes['RegisterBannerResponse'] = ResolversParentTypes['RegisterBannerResponse']> = {
  message?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type RegisterInventoryEntryResultResolvers<ContextType = any, ParentType extends ResolversParentTypes['RegisterInventoryEntryResult'] = ResolversParentTypes['RegisterInventoryEntryResult']> = {
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  message?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  origin?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  replayed?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
  stock?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  unitCost?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  unitId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  unitType?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  units?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  value?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
};

export type ReleaseAnomalousCommitmentsResultResolvers<ContextType = any, ParentType extends ResolversParentTypes['ReleaseAnomalousCommitmentsResult'] = ResolversParentTypes['ReleaseAnomalousCommitmentsResult']> = {
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  dryRun?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  message?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  origins?: Resolver<Array<ResolversTypes['ReleasedAnomalyOrigin']>, ParentType, ContextType>;
  released?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type ReleasedAnomalyOriginResolvers<ContextType = any, ParentType extends ResolversParentTypes['ReleasedAnomalyOrigin'] = ResolversParentTypes['ReleasedAnomalyOrigin']> = {
  anomaly?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  outstanding?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  source?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type ReportCatalogCategoryResolvers<ContextType = any, ParentType extends ResolversParentTypes['ReportCatalogCategory'] = ResolversParentTypes['ReportCatalogCategory']> = {
  category?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  label?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  reports?: Resolver<Array<ResolversTypes['ReportDefinition']>, ParentType, ContextType>;
};

export type ReportCatalogResponseResolvers<ContextType = any, ParentType extends ResolversParentTypes['ReportCatalogResponse'] = ResolversParentTypes['ReportCatalogResponse']> = {
  categories?: Resolver<Array<ResolversTypes['ReportCatalogCategory']>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type ReportDefinitionResolvers<ContextType = any, ParentType extends ResolversParentTypes['ReportDefinition'] = ResolversParentTypes['ReportDefinition']> = {
  availableFields?: Resolver<Array<ResolversTypes['ReportFieldDefinition']>, ParentType, ContextType>;
  category?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  description?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  disabledReason?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  enabled?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  filters?: Resolver<Array<ResolversTypes['ReportFilterDefinition']>, ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  name?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  supportedFormats?: Resolver<Array<ResolversTypes['ReportFormat']>, ParentType, ContextType>;
  supportsMultipleSelection?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type ReportDownloadResponseResolvers<ContextType = any, ParentType extends ResolversParentTypes['ReportDownloadResponse'] = ResolversParentTypes['ReportDownloadResponse']> = {
  fileName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  mimeType?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type ReportErrorEntryResolvers<ContextType = any, ParentType extends ResolversParentTypes['ReportErrorEntry'] = ResolversParentTypes['ReportErrorEntry']> = {
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  path?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  type?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
};

export type ReportFieldDefinitionResolvers<ContextType = any, ParentType extends ResolversParentTypes['ReportFieldDefinition'] = ResolversParentTypes['ReportFieldDefinition']> = {
  key?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  label?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  type?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type ReportFilterDefinitionResolvers<ContextType = any, ParentType extends ResolversParentTypes['ReportFilterDefinition'] = ResolversParentTypes['ReportFilterDefinition']> = {
  key?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  label?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  multiple?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  options?: Resolver<Maybe<Array<ResolversTypes['ReportFilterOption']>>, ParentType, ContextType>;
  type?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type ReportFilterOptionResolvers<ContextType = any, ParentType extends ResolversParentTypes['ReportFilterOption'] = ResolversParentTypes['ReportFilterOption']> = {
  label?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  value?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type ReportJobResolvers<ContextType = any, ParentType extends ResolversParentTypes['ReportJob'] = ResolversParentTypes['ReportJob']> = {
  attempts?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  createdAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  durationMs?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  endDate?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  errorMessage?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  expiresAt?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  fileName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  fileSize?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  finishedAt?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  format?: Resolver<ResolversTypes['ReportFormat'], ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  mimeType?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  progress?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  recordsProcessed?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  reportIds?: Resolver<Array<ResolversTypes['String']>, ParentType, ContextType>;
  stage?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  startDate?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  startedAt?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  status?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  timezone?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type ReportJobListResponseResolvers<ContextType = any, ParentType extends ResolversParentTypes['ReportJobListResponse'] = ResolversParentTypes['ReportJobListResponse']> = {
  jobs?: Resolver<Array<ResolversTypes['ReportJob']>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type ReportJobResponseResolvers<ContextType = any, ParentType extends ResolversParentTypes['ReportJobResponse'] = ResolversParentTypes['ReportJobResponse']> = {
  errors?: Resolver<Maybe<Array<ResolversTypes['ReportErrorEntry']>>, ParentType, ContextType>;
  job?: Resolver<Maybe<ResolversTypes['ReportJob']>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type ResolvedConfigurationResolvers<ContextType = any, ParentType extends ResolversParentTypes['ResolvedConfiguration'] = ResolversParentTypes['ResolvedConfiguration']> = {
  componentName?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  key?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  sourceScope?: Resolver<ResolversTypes['ConfigurationScope'], ParentType, ContextType>;
  updatedAt?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  value?: Resolver<Maybe<ResolversTypes['JSON']>, ParentType, ContextType>;
  version?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type ResponseResolvers<ContextType = any, ParentType extends ResolversParentTypes['Response'] = ResolversParentTypes['Response']> = {
  errors?: Resolver<Maybe<Array<Maybe<ResolversTypes['errors']>>>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  success?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
};

export type ResponseAllOrderStatusTypesResolvers<ContextType = any, ParentType extends ResolversParentTypes['ResponseAllOrderStatusTypes'] = ResolversParentTypes['ResponseAllOrderStatusTypes']> = {
  data?: Resolver<Maybe<Array<Maybe<ResolversTypes['OrderStatusType']>>>, ParentType, ContextType>;
  errors?: Resolver<Maybe<Array<Maybe<ResolversTypes['errors']>>>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  pagination?: Resolver<Maybe<ResolversTypes['Pagination']>, ParentType, ContextType>;
  success?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
};

export type ResponseAllTagsResolvers<ContextType = any, ParentType extends ResolversParentTypes['ResponseAllTags'] = ResolversParentTypes['ResponseAllTags']> = {
  data?: Resolver<Maybe<Array<Maybe<ResolversTypes['TagsProduct']>>>, ParentType, ContextType>;
  errors?: Resolver<Maybe<Array<Maybe<ResolversTypes['errors']>>>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  pagination?: Resolver<Maybe<ResolversTypes['Pagination']>, ParentType, ContextType>;
  success?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
};

export type ResponseAvailableProductResolvers<ContextType = any, ParentType extends ResolversParentTypes['ResponseAvailableProduct'] = ResolversParentTypes['ResponseAvailableProduct']> = {
  data?: Resolver<Maybe<Array<Maybe<ResolversTypes['AvailableProduct']>>>, ParentType, ContextType>;
  errors?: Resolver<Maybe<Array<Maybe<ResolversTypes['errors']>>>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  success?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
};

export type ResponseCategoryProductResolvers<ContextType = any, ParentType extends ResolversParentTypes['ResponseCategoryProduct'] = ResolversParentTypes['ResponseCategoryProduct']> = {
  data?: Resolver<Maybe<ResolversTypes['catProducts']>, ParentType, ContextType>;
  errors?: Resolver<Maybe<Array<Maybe<ResolversTypes['errors']>>>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  success?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
};

export type ResponseCategoryProductImageResolvers<ContextType = any, ParentType extends ResolversParentTypes['ResponseCategoryProductImage'] = ResolversParentTypes['ResponseCategoryProductImage']> = {
  data?: Resolver<Maybe<ResolversTypes['CategoryProductImage']>, ParentType, ContextType>;
  message?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type ResponseClientResolvers<ContextType = any, ParentType extends ResolversParentTypes['ResponseClient'] = ResolversParentTypes['ResponseClient']> = {
  data?: Resolver<Maybe<ResolversTypes['Clients']>, ParentType, ContextType>;
  errors?: Resolver<Maybe<Array<Maybe<ResolversTypes['errors']>>>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  success?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
};

export type ResponseClientsResolvers<ContextType = any, ParentType extends ResolversParentTypes['ResponseClients'] = ResolversParentTypes['ResponseClients']> = {
  counts?: Resolver<Maybe<ResolversTypes['ClientStatusCounts']>, ParentType, ContextType>;
  data?: Resolver<Maybe<Array<Maybe<ResolversTypes['Clients']>>>, ParentType, ContextType>;
  errors?: Resolver<Maybe<Array<Maybe<ResolversTypes['errors']>>>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  pagination?: Resolver<Maybe<ResolversTypes['Pagination']>, ParentType, ContextType>;
  success?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
};

export type ResponseDashboardComponentResolvers<ContextType = any, ParentType extends ResolversParentTypes['ResponseDashboardComponent'] = ResolversParentTypes['ResponseDashboardComponent']> = {
  data?: Resolver<Maybe<ResolversTypes['DashboardComponent']>, ParentType, ContextType>;
  errors?: Resolver<Maybe<Array<Maybe<ResolversTypes['errors']>>>, ParentType, ContextType>;
  id?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  success?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
};

export type ResponseExtProductResolvers<ContextType = any, ParentType extends ResolversParentTypes['ResponseExtProduct'] = ResolversParentTypes['ResponseExtProduct']> = {
  data?: Resolver<Maybe<Array<Maybe<ResolversTypes['ExtProductFood']>>>, ParentType, ContextType>;
  errors?: Resolver<Maybe<Array<Maybe<ResolversTypes['errors']>>>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  success?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
};

export type ResponseExtProductFoodSubOptionalResolvers<ContextType = any, ParentType extends ResolversParentTypes['ResponseExtProductFoodSubOptional'] = ResolversParentTypes['ResponseExtProductFoodSubOptional']> = {
  data?: Resolver<Maybe<ResolversTypes['ExtProductFoodSubOptional']>, ParentType, ContextType>;
  errors?: Resolver<Maybe<Array<Maybe<ResolversTypes['errors']>>>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  success?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
};

export type ResponseExtraProductImageResolvers<ContextType = any, ParentType extends ResolversParentTypes['ResponseExtraProductImage'] = ResolversParentTypes['ResponseExtraProductImage']> = {
  data?: Resolver<Maybe<ResolversTypes['ExtraProductImage']>, ParentType, ContextType>;
  message?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type ResponseGoalResolvers<ContextType = any, ParentType extends ResolversParentTypes['ResponseGoal'] = ResolversParentTypes['ResponseGoal']> = {
  data?: Resolver<Maybe<ResolversTypes['GoalData']>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  success?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
};

export type ResponseManageStockResolvers<ContextType = any, ParentType extends ResolversParentTypes['ResponseManageStock'] = ResolversParentTypes['ResponseManageStock']> = {
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  data?: Resolver<Maybe<ResolversTypes['ManageStockProduct']>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  success?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
};

export type ResponseManagedUnitsInStockResolvers<ContextType = any, ParentType extends ResolversParentTypes['ResponseManagedUnitsInStock'] = ResolversParentTypes['ResponseManagedUnitsInStock']> = {
  data?: Resolver<Maybe<Array<Maybe<ResolversTypes['ManagedUnit']>>>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  pagination?: Resolver<Maybe<ResolversTypes['ManagedUnitsPagination']>, ParentType, ContextType>;
  success?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
};

export type ResponseMessageImageProductResolvers<ContextType = any, ParentType extends ResolversParentTypes['ResponseMessageImageProduct'] = ResolversParentTypes['ResponseMessageImageProduct']> = {
  data?: Resolver<Maybe<ResolversTypes['IResponseData']>, ParentType, ContextType>;
  errors?: Resolver<Maybe<Array<Maybe<ResolversTypes['errors']>>>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  success?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
};

export type ResponseOrderStatusTypeResolvers<ContextType = any, ParentType extends ResolversParentTypes['ResponseOrderStatusType'] = ResolversParentTypes['ResponseOrderStatusType']> = {
  data?: Resolver<Maybe<ResolversTypes['OrderStatusType']>, ParentType, ContextType>;
  errors?: Resolver<Maybe<Array<Maybe<ResolversTypes['errors']>>>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  success?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
};

export type ResponseProductResolvers<ContextType = any, ParentType extends ResolversParentTypes['ResponseProduct'] = ResolversParentTypes['ResponseProduct']> = {
  data?: Resolver<Maybe<ResolversTypes['ProductFood']>, ParentType, ContextType>;
  errors?: Resolver<Maybe<Array<Maybe<ResolversTypes['errors']>>>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  success?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
};

export type ResponseRolesResolvers<ContextType = any, ParentType extends ResolversParentTypes['ResponseRoles'] = ResolversParentTypes['ResponseRoles']> = {
  data?: Resolver<Maybe<Array<Maybe<ResolversTypes['Roles']>>>, ParentType, ContextType>;
  errors?: Resolver<Maybe<Array<Maybe<ResolversTypes['errors']>>>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  pagination?: Resolver<Maybe<ResolversTypes['Pagination']>, ParentType, ContextType>;
  success?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
};

export type ResponseSalesStoreResolvers<ContextType = any, ParentType extends ResolversParentTypes['ResponseSalesStore'] = ResolversParentTypes['ResponseSalesStore']> = {
  data?: Resolver<Maybe<ResolversTypes['StoreOrders']>, ParentType, ContextType>;
  errors?: Resolver<Maybe<Array<Maybe<ResolversTypes['errors']>>>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  success?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
};

export type ResponseScheduleStoreResolvers<ContextType = any, ParentType extends ResolversParentTypes['ResponseScheduleStore'] = ResolversParentTypes['ResponseScheduleStore']> = {
  data?: Resolver<Maybe<ResolversTypes['StoreSchedule']>, ParentType, ContextType>;
  errors?: Resolver<Maybe<Array<Maybe<ResolversTypes['errors']>>>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  success?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
};

export type ResponseShoppingCartResolvers<ContextType = any, ParentType extends ResolversParentTypes['ResponseShoppingCart'] = ResolversParentTypes['ResponseShoppingCart']> = {
  data?: Resolver<Maybe<ResolversTypes['ShoppingCart']>, ParentType, ContextType>;
  errors?: Resolver<Maybe<Array<Maybe<ResolversTypes['errors']>>>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  success?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
};

export type ResponseUploadLogoResolvers<ContextType = any, ParentType extends ResolversParentTypes['ResponseUploadLogo'] = ResolversParentTypes['ResponseUploadLogo']> = {
  data?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  errors?: Resolver<Maybe<Array<Maybe<ResolversTypes['errors']>>>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  success?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
};

export type RewardsAchievementResolvers<ContextType = any, ParentType extends ResolversParentTypes['RewardsAchievement'] = ResolversParentTypes['RewardsAchievement']> = {
  backed?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
  category?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  code?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  color?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  confirmation?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  description?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  draftReason?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  earnedAt?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  frequency?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  icon?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  metric?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  name?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  progress?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  rarity?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  requiresFeature?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  shape?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  state?: Resolver<ResolversTypes['RewardsAchievementState'], ParentType, ContextType>;
  target?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  unit?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  unlocks?: Resolver<Array<ResolversTypes['String']>, ParentType, ContextType>;
  validation?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  xp?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type RewardsBudgetResolvers<ContextType = any, ParentType extends ResolversParentTypes['RewardsBudget'] = ResolversParentTypes['RewardsBudget']> = {
  capCoins?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  closedAt?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  createdAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  createdBy?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  name?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  period?: Resolver<ResolversTypes['RewardsBudgetPeriod'], ParentType, ContextType>;
  periodKey?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  reservedCoins?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  status?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  usedCoins?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type RewardsCampaignResolvers<ContextType = any, ParentType extends ResolversParentTypes['RewardsCampaign'] = ResolversParentTypes['RewardsCampaign']> = {
  activatedAt?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  activatedBy?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  budgetId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  coins?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  createdAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  createdBy?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  endedAt?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  endsAt?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  name?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  startsAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  status?: Resolver<ResolversTypes['RewardsCampaignStatus'], ParentType, ContextType>;
  triggerKind?: Resolver<ResolversTypes['RewardsCampaignTrigger'], ParentType, ContextType>;
  triggerRef?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type RewardsCampaignGrantResolvers<ContextType = any, ParentType extends ResolversParentTypes['RewardsCampaignGrant'] = ResolversParentTypes['RewardsCampaignGrant']> = {
  campaignId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  coins?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  createdAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  factKey?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  outstandingCoins?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  reason?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  reversedAt?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  reversedCoins?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  status?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type RewardsCampaignOperationsResolvers<ContextType = any, ParentType extends ResolversParentTypes['RewardsCampaignOperations'] = ResolversParentTypes['RewardsCampaignOperations']> = {
  budgets?: Resolver<Array<ResolversTypes['RewardsBudget']>, ParentType, ContextType>;
  campaigns?: Resolver<Array<ResolversTypes['RewardsCampaign']>, ParentType, ContextType>;
  deliveries?: Resolver<Array<ResolversTypes['RewardsDelivery']>, ParentType, ContextType>;
  deliveryProvider?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  grants?: Resolver<Array<ResolversTypes['RewardsCampaignGrant']>, ParentType, ContextType>;
};

export type RewardsCatalogItemResolvers<ContextType = any, ParentType extends ResolversParentTypes['RewardsCatalogItem'] = ResolversParentTypes['RewardsCatalogItem']> = {
  active?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  cost?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  fulfillment?: Resolver<ResolversTypes['RewardsFulfillment'], ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  name?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  providerSku?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
};

export type RewardsChallengeResolvers<ContextType = any, ParentType extends ResolversParentTypes['RewardsChallenge'] = ResolversParentTypes['RewardsChallenge']> = {
  draftRule?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  draftXp?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  name?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  publishedVersion?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  revision?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type RewardsChallengeProgressResolvers<ContextType = any, ParentType extends ResolversParentTypes['RewardsChallengeProgress'] = ResolversParentTypes['RewardsChallengeProgress']> = {
  challengeId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  challengeVersion?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  evaluatedAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  explanation?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  matched?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  periodStart?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  xp?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type RewardsChallengeVersionResolvers<ContextType = any, ParentType extends ResolversParentTypes['RewardsChallengeVersion'] = ResolversParentTypes['RewardsChallengeVersion']> = {
  challengeId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  name?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  publishedAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  publishedBy?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  rule?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  version?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  xp?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type RewardsCoinEntryResolvers<ContextType = any, ParentType extends ResolversParentTypes['RewardsCoinEntry'] = ResolversParentTypes['RewardsCoinEntry']> = {
  actorId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  createdAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  delta?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  reason?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  sourceId?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  type?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type RewardsCoinGrantResolvers<ContextType = any, ParentType extends ResolversParentTypes['RewardsCoinGrant'] = ResolversParentTypes['RewardsCoinGrant']> = {
  amount?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  approvedAt?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  approvedBy?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  reason?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  requestedAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  requestedBy?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  sourceId?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type RewardsDeliveryResolvers<ContextType = any, ParentType extends ResolversParentTypes['RewardsDelivery'] = ResolversParentTypes['RewardsDelivery']> = {
  attempts?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  createdAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  deliveredAt?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  lastError?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  nextAttemptAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  provider?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  providerReference?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  reconciledAt?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  redemptionId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  sku?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  status?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type RewardsFeatureResolvers<ContextType = any, ParentType extends ResolversParentTypes['RewardsFeature'] = ResolversParentTypes['RewardsFeature']> = {
  actionHref?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  actionLabel?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  confirmation?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  description?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  duration?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  graceEndsAt?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  grantedAt?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  icon?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  key?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  lockedDescription?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  lockedTitle?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  name?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  revocation?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  source?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  state?: Resolver<ResolversTypes['RewardsFeatureState'], ParentType, ContextType>;
  unlockedBy?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  unlockedByName?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  vestedAt?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
};

export type RewardsFeatureAccessStateResolvers<ContextType = any, ParentType extends ResolversParentTypes['RewardsFeatureAccessState'] = ResolversParentTypes['RewardsFeatureAccessState']> = {
  features?: Resolver<Array<ResolversTypes['RewardsFeature']>, ParentType, ContextType>;
  notifications?: Resolver<Array<ResolversTypes['RewardsNotification']>, ParentType, ContextType>;
  storeId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
};

export type RewardsLevelResolvers<ContextType = any, ParentType extends ResolversParentTypes['RewardsLevel'] = ResolversParentTypes['RewardsLevel']> = {
  color?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  icon?: Resolver<ResolversTypes['RewardsLevelIcon'], ParentType, ContextType>;
  minXp?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  name?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type RewardsLevelTransitionResolvers<ContextType = any, ParentType extends ResolversParentTypes['RewardsLevelTransition'] = ResolversParentTypes['RewardsLevelTransition']> = {
  direction?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  fromLevel?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  fromXp?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  occurredAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  programVersion?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  reason?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  seq?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  toLevel?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  toXp?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type RewardsMerchantLevelResolvers<ContextType = any, ParentType extends ResolversParentTypes['RewardsMerchantLevel'] = ResolversParentTypes['RewardsMerchantLevel']> = {
  current?: Resolver<Maybe<ResolversTypes['RewardsLevel']>, ParentType, ContextType>;
  levels?: Resolver<Array<ResolversTypes['RewardsLevel']>, ParentType, ContextType>;
  next?: Resolver<Maybe<ResolversTypes['RewardsLevel']>, ParentType, ContextType>;
  publishedAt?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  remainingXp?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  version?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  xp?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type RewardsMetricOptionResolvers<ContextType = any, ParentType extends ResolversParentTypes['RewardsMetricOption'] = ResolversParentTypes['RewardsMetricOption']> = {
  key?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  label?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  unit?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type RewardsNotificationResolvers<ContextType = any, ParentType extends ResolversParentTypes['RewardsNotification'] = ResolversParentTypes['RewardsNotification']> = {
  createdAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  kind?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  payload?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type RewardsProfileResolvers<ContextType = any, ParentType extends ResolversParentTypes['RewardsProfile'] = ResolversParentTypes['RewardsProfile']> = {
  achievements?: Resolver<Array<ResolversTypes['RewardsAchievement']>, ParentType, ContextType>;
  confirmedAt?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  confirmedLevel?: Resolver<Maybe<ResolversTypes['RewardsProgramLevel']>, ParentType, ContextType>;
  confirmedXp?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  features?: Resolver<Array<ResolversTypes['RewardsFeature']>, ParentType, ContextType>;
  highest?: Resolver<ResolversTypes['RewardsProgramLevel'], ParentType, ContextType>;
  historicalXp?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  history?: Resolver<Array<ResolversTypes['RewardsLevelTransition']>, ParentType, ContextType>;
  level?: Resolver<ResolversTypes['RewardsProgramLevel'], ParentType, ContextType>;
  levels?: Resolver<Array<ResolversTypes['RewardsProgramLevel']>, ParentType, ContextType>;
  metricsAt?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  missingRequirements?: Resolver<Array<ResolversTypes['String']>, ParentType, ContextType>;
  next?: Resolver<Maybe<ResolversTypes['RewardsProgramLevel']>, ParentType, ContextType>;
  notifications?: Resolver<Array<ResolversTypes['RewardsNotification']>, ParentType, ContextType>;
  pausedXp?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  programName?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  programVersion?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  progressBasisPoints?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  remainingXp?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  storeId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  streak?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  sync?: Resolver<ResolversTypes['RewardsSyncState'], ParentType, ContextType>;
  xp?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type RewardsProgramDraftResolvers<ContextType = any, ParentType extends ResolversParentTypes['RewardsProgramDraft'] = ResolversParentTypes['RewardsProgramDraft']> = {
  definitionJson?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  metricCatalog?: Resolver<Array<ResolversTypes['RewardsMetricOption']>, ParentType, ContextType>;
  metrics?: Resolver<Array<ResolversTypes['String']>, ParentType, ContextType>;
  publishedAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  source?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  version?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type RewardsProgramLevelResolvers<ContextType = any, ParentType extends ResolversParentTypes['RewardsProgramLevel'] = ResolversParentTypes['RewardsProgramLevel']> = {
  code?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  color?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  description?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  icon?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  minXp?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  name?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  rarity?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  requires?: Resolver<Array<ResolversTypes['String']>, ParentType, ContextType>;
  requiresNames?: Resolver<Array<ResolversTypes['String']>, ParentType, ContextType>;
  state?: Resolver<ResolversTypes['RewardsLevelState'], ParentType, ContextType>;
  unlocks?: Resolver<Array<ResolversTypes['String']>, ParentType, ContextType>;
};

export type RewardsProgramPreviewResolvers<ContextType = any, ParentType extends ResolversParentTypes['RewardsProgramPreview'] = ResolversParentTypes['RewardsProgramPreview']> = {
  currentLevel?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  newAchievements?: Resolver<Array<ResolversTypes['String']>, ParentType, ContextType>;
  projectedLevel?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  removedAchievements?: Resolver<Array<ResolversTypes['String']>, ParentType, ContextType>;
  xp?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type RewardsRedemptionResolvers<ContextType = any, ParentType extends ResolversParentTypes['RewardsRedemption'] = ResolversParentTypes['RewardsRedemption']> = {
  actorId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  cost?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  createdAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  resolutionReference?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  resolvedAt?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  resolvedBy?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  rewardId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  rewardName?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  status?: Resolver<ResolversTypes['RewardsRedemptionStatus'], ParentType, ContextType>;
};

export type RewardsRuleSimulationResolvers<ContextType = any, ParentType extends ResolversParentTypes['RewardsRuleSimulation'] = ResolversParentTypes['RewardsRuleSimulation']> = {
  explanation?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  matched?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
};

export type RewardsSyncCredentialResolvers<ContextType = any, ParentType extends ResolversParentTypes['RewardsSyncCredential'] = ResolversParentTypes['RewardsSyncCredential']> = {
  installationId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  token?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type RewardsSyncInstallationResolvers<ContextType = any, ParentType extends ResolversParentTypes['RewardsSyncInstallation'] = ResolversParentTypes['RewardsSyncInstallation']> = {
  coverageFrom?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  createdAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  createdBy?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  installationId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  label?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  lastSeenAt?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  revokedAt?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  status?: Resolver<ResolversTypes['RewardsSyncInstallationStatus'], ParentType, ContextType>;
  watermark?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
};

export type RewardsSyncStateResolvers<ContextType = any, ParentType extends ResolversParentTypes['RewardsSyncState'] = ResolversParentTypes['RewardsSyncState']> = {
  capturedThrough?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  pending?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  quarantined?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  status?: Resolver<ResolversTypes['RewardsSyncStatus'], ParentType, ContextType>;
};

export type RewardsWalletAccessResolvers<ContextType = any, ParentType extends ResolversParentTypes['RewardsWalletAccess'] = ResolversParentTypes['RewardsWalletAccess']> = {
  actorId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  available?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  canOperate?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  canRedeem?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  isPlatformOperator?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type RewardsXpEntryResolvers<ContextType = any, ParentType extends ResolversParentTypes['RewardsXpEntry'] = ResolversParentTypes['RewardsXpEntry']> = {
  actorId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  challengeId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  challengeVersion?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  createdAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  delta?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  periodStart?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  revision?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type RoadResolvers<ContextType = any, ParentType extends ResolversParentTypes['Road'] = ResolversParentTypes['Road']> = {
  rDatCre?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
  rDatMod?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
  rId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  rName?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  rState?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
};

export type RolesResolvers<ContextType = any, ParentType extends ResolversParentTypes['Roles'] = ResolversParentTypes['Roles']> = {
  createdAt?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
  description?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  idRole?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  idStore?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  name?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  permissions?: Resolver<ResolversTypes['JSON'], ParentType, ContextType>;
  priority?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  state?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  updatedAt?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
};

export type SaleAttendantResolvers<ContextType = any, ParentType extends ResolversParentTypes['SaleAttendant'] = ResolversParentTypes['SaleAttendant']> = {
  employeeId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  name?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  role?: Resolver<Maybe<ResolversTypes['SalePaymentActorRole']>, ParentType, ContextType>;
};

export type SaleCalculatedExactResolvers<ContextType = any, ParentType extends ResolversParentTypes['SaleCalculatedExact'] = ResolversParentTypes['SaleCalculatedExact']> = {
  courtesyAmount?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  delivery?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  discountAmount?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  discountableSubtotal?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  extraGross?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  extraNet?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  globalDiscountValue?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  grandTotal?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  netTotal?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  nominalGross?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  payableTotal?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  productGross?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  productNet?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  subtotal?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  tip?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  totalDiscounts?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  totalVat?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type SaleCalculatedExtraResolvers<ContextType = any, ParentType extends ResolversParentTypes['SaleCalculatedExtra'] = ResolversParentTypes['SaleCalculatedExtra']> = {
  discountAmount?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  gross?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  net?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  quantity?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  tax?: Resolver<Maybe<ResolversTypes['SaleLineTax']>, ParentType, ContextType>;
};

export type SaleCalculatedLineResolvers<ContextType = any, ParentType extends ResolversParentTypes['SaleCalculatedLine'] = ResolversParentTypes['SaleCalculatedLine']> = {
  commercialDiscountAmount?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  courtesyAmount?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  discountAmount?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  discountableSubtotal?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  extras?: Resolver<Array<ResolversTypes['SaleCalculatedExtra']>, ParentType, ContextType>;
  extrasNet?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  extrasTotal?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  free?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  globalDiscountAmount?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  lineSubtotal?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  netTotal?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  originalProductTotal?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  productGross?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  productNet?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  quantity?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  tax?: Resolver<Maybe<ResolversTypes['SaleLineTax']>, ParentType, ContextType>;
  unitPrice?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  vatAmount?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
};

export type SaleCalculatedTotalsResolvers<ContextType = any, ParentType extends ResolversParentTypes['SaleCalculatedTotals'] = ResolversParentTypes['SaleCalculatedTotals']> = {
  courtesyAmount?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  delivery?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  discountAmount?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  discountableSubtotal?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  exact?: Resolver<ResolversTypes['SaleCalculatedExact'], ParentType, ContextType>;
  extraNet?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  globalDiscountPercent?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  globalDiscountRequestedValue?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  globalDiscountType?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  globalDiscountValue?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  grandTotal?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  grandTotalAfterGlobalDiscount?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  lines?: Resolver<Array<ResolversTypes['SaleCalculatedLine']>, ParentType, ContextType>;
  netTotal?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  nominalGross?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  payableTotal?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  productGross?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  productNet?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  protectedExtras?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  subtotal?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  taxAdded?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  taxBase?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  taxBorneByMerchant?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  taxIncluded?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  taxTotal?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  tip?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  totalDiscounts?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  totalExtras?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  totalVat?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  totals?: Resolver<Array<ResolversTypes['OrderTotals']>, ParentType, ContextType>;
  warnings?: Resolver<Array<ResolversTypes['String']>, ParentType, ContextType>;
};

export type SaleCancellationBlockerResolvers<ContextType = any, ParentType extends ResolversParentTypes['SaleCancellationBlocker'] = ResolversParentTypes['SaleCancellationBlocker']> = {
  amountMinor?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  code?: Resolver<ResolversTypes['SaleCancellationBlockerCode'], ParentType, ContextType>;
};

export type SaleCancellationChargesResolvers<ContextType = any, ParentType extends ResolversParentTypes['SaleCancellationCharges'] = ResolversParentTypes['SaleCancellationCharges']> = {
  appliedMinor?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  confirmedCollections?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  deliveryMinor?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  deliveryMode?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  externalDeliveryMinor?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  merchandiseMinor?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  paymentKind?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  pendingCollections?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  roundingMinor?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  settledMinor?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  thirdPartyDeliveryMinor?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  tipMinor?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  unexplainedMinor?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
};

export type SaleCancellationFollowUpResolvers<ContextType = any, ParentType extends ResolversParentTypes['SaleCancellationFollowUp'] = ResolversParentTypes['SaleCancellationFollowUp']> = {
  fiscalStatus?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  kind?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  nextAction?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  operationId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  phase?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  providerVerified?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  refundId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  requestedAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  saleReference?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  updatedAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type SaleCancellationRecoveryResultResolvers<ContextType = any, ParentType extends ResolversParentTypes['SaleCancellationRecoveryResult'] = ResolversParentTypes['SaleCancellationRecoveryResult']> = {
  cancellation?: Resolver<ResolversTypes['SaleCancellationView'], ParentType, ContextType>;
  outcome?: Resolver<ResolversTypes['SaleCancellationRecoveryOutcome'], ParentType, ContextType>;
};

export type SaleCancellationViewResolvers<ContextType = any, ParentType extends ResolversParentTypes['SaleCancellationView'] = ResolversParentTypes['SaleCancellationView']> = {
  blockers?: Resolver<Array<ResolversTypes['SaleCancellationBlocker']>, ParentType, ContextType>;
  canRequest?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  cancellationStatus?: Resolver<ResolversTypes['SaleCancellationState'], ParentType, ContextType>;
  cashVerified?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  charges?: Resolver<Maybe<ResolversTypes['SaleCancellationCharges']>, ParentType, ContextType>;
  commercialStatus?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  confirmedRefundMinor?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  confirmedTaxes?: Resolver<Maybe<Array<ResolversTypes['SaleRefundTaxPortion']>>, ParentType, ContextType>;
  effectiveMerchandiseMinor?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  excludedChargesMinor?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  fiscalDocumentReference?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  fiscalIssuedAt?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  fiscalStatus?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  historicalState?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  issues?: Resolver<Array<ResolversTypes['String']>, ParentType, ContextType>;
  kardexVerified?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  latestCancellationRefund?: Resolver<Maybe<ResolversTypes['SaleRefundView']>, ParentType, ContextType>;
  lines?: Resolver<Array<ResolversTypes['SaleRefundAccountingLine']>, ParentType, ContextType>;
  operationId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  operationPhase?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  originalCollectedMinor?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  originalMerchandiseMinor?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  paymentKind?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  pendingRefundMinor?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  providerAmountMinor?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  providerReference?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  providerSettledAt?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  providerVerified?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
  providerVerifiedAt?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  remainingTaxes?: Resolver<Maybe<Array<ResolversTypes['SaleRefundTaxPortion']>>, ParentType, ContextType>;
  saleId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  saleReference?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  verified?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type SaleCashRoundingResolvers<ContextType = any, ParentType extends ResolversParentTypes['SaleCashRounding'] = ResolversParentTypes['SaleCashRounding']> = {
  applied?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  collectedMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  roundingMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  saleTotalMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type SaleDeliveryResolvers<ContextType = any, ParentType extends ResolversParentTypes['SaleDelivery'] = ResolversParentTypes['SaleDelivery']> = {
  beneficiary?: Resolver<ResolversTypes['DeliveryParty'], ParentType, ContextType>;
  collector?: Resolver<ResolversTypes['DeliveryParty'], ParentType, ContextType>;
  createdAt?: Resolver<ResolversTypes['DateTime'], ParentType, ContextType>;
  createdBy?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  currency?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  customerFee?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  customerFeeMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  deliveryStatus?: Resolver<ResolversTypes['DeliveryStatus'], ParentType, ContextType>;
  externalCharge?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  externalChargeMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  idStore?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  merchantCost?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  merchantCostMinor?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  merchantRevenue?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  merchantRevenueMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  methodCode?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  methodId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  methodName?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  methodRevision?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  mode?: Resolver<ResolversTypes['DeliveryMode'], ParentType, ContextType>;
  policyVersion?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  posCharge?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  posChargeMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  providerCost?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  providerCostMinor?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  providerName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  providerRef?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  providerType?: Resolver<ResolversTypes['DeliveryProvider'], ParentType, ContextType>;
  saleId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  saleReference?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  thirdPartyPayable?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  thirdPartyPayableMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  updatedAt?: Resolver<ResolversTypes['DateTime'], ParentType, ContextType>;
  updatedBy?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  __isTypeOf?: IsTypeOfResolverFn<ParentType, ContextType>;
};

export type SaleFinancialExactResolvers<ContextType = any, ParentType extends ResolversParentTypes['SaleFinancialExact'] = ResolversParentTypes['SaleFinancialExact']> = {
  change?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  delivery?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  discountAmount?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  gross?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  netTotal?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  payableTotal?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  tip?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type SaleFinancialSettlementResolvers<ContextType = any, ParentType extends ResolversParentTypes['SaleFinancialSettlement'] = ResolversParentTypes['SaleFinancialSettlement']> = {
  checkoutTotal?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  classification?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  currency?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  customerFee?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  customerTotal?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  deliveryRevenue?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  externalCharge?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  merchandiseNet?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  merchantCost?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  merchantRevenue?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  mode?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  policyVersion?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  posCharge?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  thirdPartyPayable?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  tip?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type SaleFinancialsResolvers<ContextType = any, ParentType extends ResolversParentTypes['SaleFinancials'] = ResolversParentTypes['SaleFinancials']> = {
  breakdownVerified?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  calculated?: Resolver<Maybe<ResolversTypes['SaleCalculatedTotals']>, ParentType, ContextType>;
  change?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  currency?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  delivery?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  deliveryIssues?: Resolver<Maybe<Array<ResolversTypes['String']>>, ParentType, ContextType>;
  deliveryVerified?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
  discountAmount?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  exact?: Resolver<ResolversTypes['SaleFinancialExact'], ParentType, ContextType>;
  gross?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  issues?: Resolver<Array<ResolversTypes['String']>, ParentType, ContextType>;
  netTotal?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  payableTotal?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  persisted?: Resolver<ResolversTypes['SalePersistedAmounts'], ParentType, ContextType>;
  settlement?: Resolver<Maybe<ResolversTypes['SaleFinancialSettlement']>, ParentType, ContextType>;
  source?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  summary?: Resolver<Array<ResolversTypes['SaleSummaryRow']>, ParentType, ContextType>;
  tax?: Resolver<Maybe<ResolversTypes['SaleTaxTotals']>, ParentType, ContextType>;
  tip?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  valid?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type SaleLineTaxResolvers<ContextType = any, ParentType extends ResolversParentTypes['SaleLineTax'] = ResolversParentTypes['SaleLineTax']> = {
  amount?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  base?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  code?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  included?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  kind?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  rate?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
};

export type SalePaymentEvidenceResolvers<ContextType = any, ParentType extends ResolversParentTypes['SalePaymentEvidence'] = ResolversParentTypes['SalePaymentEvidence']> = {
  actorEmployeeId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  actorEmployeeName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  actorId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  actorName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  actorRole?: Resolver<Maybe<ResolversTypes['SalePaymentActorRole']>, ParentType, ContextType>;
  amountAppliedMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  cashChangeMinor?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  cashTenderedMinor?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  confirmationSource?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  confirmedAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  direction?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  methodNameSnapshot?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  payId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  paymentKind?: Resolver<ResolversTypes['FinancialPaymentKind'], ParentType, ContextType>;
  registerId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  registerName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  roundingDeltaMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  sessionId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  sessionOpenedAt?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  settlementAmountMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  status?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type SalePersistedAmountsResolvers<ContextType = any, ParentType extends ResolversParentTypes['SalePersistedAmounts'] = ResolversParentTypes['SalePersistedAmounts']> = {
  change?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  delivery?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  discountAmount?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  gross?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  netTotal?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  tip?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
};

export type SaleRefundAccountingResolvers<ContextType = any, ParentType extends ResolversParentTypes['SaleRefundAccounting'] = ResolversParentTypes['SaleRefundAccounting']> = {
  cancelledRefundCount?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  cancelledRefundMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  commercialStatus?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  confirmedRefundCount?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  confirmedRefundMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  confirmedTaxes?: Resolver<Array<ResolversTypes['SaleRefundTaxPortion']>, ParentType, ContextType>;
  effectiveMerchandiseMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  issues?: Resolver<Array<ResolversTypes['String']>, ParentType, ContextType>;
  kardexAudits?: Resolver<Array<ResolversTypes['SaleRefundKardexAudit']>, ParentType, ContextType>;
  kardexVerified?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  lines?: Resolver<Array<ResolversTypes['SaleRefundAccountingLine']>, ParentType, ContextType>;
  originalGrossMinor?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  originalMerchandiseMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  pendingRefundCount?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  pendingRefundMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  saleId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  saleReference?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  stockIssues?: Resolver<Array<ResolversTypes['String']>, ParentType, ContextType>;
  verified?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type SaleRefundAccountingLineResolvers<ContextType = any, ParentType extends ResolversParentTypes['SaleRefundAccountingLine'] = ResolversParentTypes['SaleRefundAccountingLine']> = {
  catalogProductId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  currentStock?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  expectedRestockedQuantity?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  extras?: Resolver<Array<ResolversTypes['SaleRefundStockExtra']>, ParentType, ContextType>;
  manageStock?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
  productName?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  remainingQuantity?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  reservedQuantity?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  restockVerified?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  restockedQuantity?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  returnedQuantity?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  shoppingCartId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  soldProductId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  soldQuantity?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  wasRestocked?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type SaleRefundCashQuoteResolvers<ContextType = any, ParentType extends ResolversParentTypes['SaleRefundCashQuote'] = ResolversParentTypes['SaleRefundCashQuote']> = {
  amountMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  cashMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  representable?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  roundingMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  taxes?: Resolver<Array<ResolversTypes['SaleRefundTaxPortion']>, ParentType, ContextType>;
};

export type SaleRefundItemViewResolvers<ContextType = any, ParentType extends ResolversParentTypes['SaleRefundItemView'] = ResolversParentTypes['SaleRefundItemView']> = {
  amountMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  disposition?: Resolver<ResolversTypes['SaleRefundDisposition'], ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  quantity?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  shoppingCartId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  taxAmountMinor?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  taxBaseMinor?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  taxCode?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  taxRate?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
};

export type SaleRefundKardexAmountResolvers<ContextType = any, ParentType extends ResolversParentTypes['SaleRefundKardexAmount'] = ResolversParentTypes['SaleRefundKardexAmount']> = {
  delta?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  key?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type SaleRefundKardexAuditResolvers<ContextType = any, ParentType extends ResolversParentTypes['SaleRefundKardexAudit'] = ResolversParentTypes['SaleRefundKardexAudit']> = {
  actual?: Resolver<Array<ResolversTypes['SaleRefundKardexAmount']>, ParentType, ContextType>;
  expected?: Resolver<Array<ResolversTypes['SaleRefundKardexAmount']>, ParentType, ContextType>;
  issues?: Resolver<Array<ResolversTypes['String']>, ParentType, ContextType>;
  refundId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  verified?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type SaleRefundPreviewResolvers<ContextType = any, ParentType extends ResolversParentTypes['SaleRefundPreview'] = ResolversParentTypes['SaleRefundPreview']> = {
  lines?: Resolver<Array<ResolversTypes['SaleRefundPreviewLine']>, ParentType, ContextType>;
  merchandiseNetMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  paymentKind?: Resolver<ResolversTypes['FinancialPaymentKind'], ParentType, ContextType>;
  pendingRefundId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  refundableMerchandiseMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  remainingRefundableMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  remainingTaxes?: Resolver<Array<ResolversTypes['SaleRefundTaxPortion']>, ParentType, ContextType>;
  saleId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  saleReference?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type SaleRefundPreviewLineResolvers<ContextType = any, ParentType extends ResolversParentTypes['SaleRefundPreviewLine'] = ResolversParentTypes['SaleRefundPreviewLine']> = {
  allocatedMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  alreadyReservedQuantity?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  blockedReason?: Resolver<Maybe<ResolversTypes['SaleRefundLineBlockReason']>, ParentType, ContextType>;
  pendingQuantity?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  productName?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  remainingMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  remainingQuantity?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  restockBlockedReason?: Resolver<Maybe<ResolversTypes['SaleRefundRestockBlockReason']>, ParentType, ContextType>;
  returnedQuantity?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  shoppingCartId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  soldQuantity?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type SaleRefundQuoteResolvers<ContextType = any, ParentType extends ResolversParentTypes['SaleRefundQuote'] = ResolversParentTypes['SaleRefundQuote']> = {
  amountMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  taxes?: Resolver<Array<ResolversTypes['SaleRefundTaxPortion']>, ParentType, ContextType>;
};

export type SaleRefundStockExtraResolvers<ContextType = any, ParentType extends ResolversParentTypes['SaleRefundStockExtra'] = ResolversParentTypes['SaleRefundStockExtra']> = {
  catalogId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  currentStock?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  expectedRestockedQuantity?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  manageStock?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
  name?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  restockVerified?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  restockedQuantity?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  soldQuantity?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  wasRestocked?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type SaleRefundTaxPortionResolvers<ContextType = any, ParentType extends ResolversParentTypes['SaleRefundTaxPortion'] = ResolversParentTypes['SaleRefundTaxPortion']> = {
  baseMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  rate?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  taxCode?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  taxMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type SaleRefundViewResolvers<ContextType = any, ParentType extends ResolversParentTypes['SaleRefundView'] = ResolversParentTypes['SaleRefundView']> = {
  amountMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  cancelReason?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  cancelledAt?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  cancelledBy?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  cashSessionId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  confirmedAt?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  confirmedBy?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  confirmedByEmployeeId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  confirmedByName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  externalReference?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  items?: Resolver<Array<ResolversTypes['SaleRefundItemView']>, ParentType, ContextType>;
  originalPaymentId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  paymentId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  reason?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  requestedAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  requestedBy?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  requestedByEmployeeId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  requestedByName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  saleId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  saleReference?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  scope?: Resolver<ResolversTypes['SaleRefundScope'], ParentType, ContextType>;
  status?: Resolver<ResolversTypes['SaleRefundStatus'], ParentType, ContextType>;
};

export type SaleSettlementResolvers<ContextType = any, ParentType extends ResolversParentTypes['SaleSettlement'] = ResolversParentTypes['SaleSettlement']> = {
  confirmedRefundMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  lastRefundAt?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  netMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  originalMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  pendingRefundMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  refundPending?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  returnedUnits?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  state?: Resolver<ResolversTypes['SaleSettlementState'], ParentType, ContextType>;
};

export type SaleSummaryRowResolvers<ContextType = any, ParentType extends ResolversParentTypes['SaleSummaryRow'] = ResolversParentTypes['SaleSummaryRow']> = {
  effect?: Resolver<ResolversTypes['SaleTotalEffect'], ParentType, ContextType>;
  exactValue?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  key?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  name?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  unit?: Resolver<ResolversTypes['SaleTotalUnit'], ParentType, ContextType>;
  value?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
};

export type SaleTableResolvers<ContextType = any, ParentType extends ResolversParentTypes['SaleTable'] = ResolversParentTypes['SaleTable']> = {
  section?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  tableId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  tableName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
};

export type SaleTaxExactResolvers<ContextType = any, ParentType extends ResolversParentTypes['SaleTaxExact'] = ResolversParentTypes['SaleTaxExact']> = {
  addedTotal?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  includedTotal?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type SaleTaxLineResolvers<ContextType = any, ParentType extends ResolversParentTypes['SaleTaxLine'] = ResolversParentTypes['SaleTaxLine']> = {
  base?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  lineCount?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  rate?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  tax?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  taxCode?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  taxKind?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type SaleTaxTotalsResolvers<ContextType = any, ParentType extends ResolversParentTypes['SaleTaxTotals'] = ResolversParentTypes['SaleTaxTotals']> = {
  addedTotal?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  engineVersion?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  exact?: Resolver<ResolversTypes['SaleTaxExact'], ParentType, ContextType>;
  includedTotal?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
};

export type SalesAmountTodayResponseResolvers<ContextType = any, ParentType extends ResolversParentTypes['SalesAmountTodayResponse'] = ResolversParentTypes['SalesAmountTodayResponse']> = {
  message?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  total?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
};

export type SalesBoardResolvers<ContextType = any, ParentType extends ResolversParentTypes['SalesBoard'] = ResolversParentTypes['SalesBoard']> = {
  counts?: Resolver<Array<ResolversTypes['SalesBoardCount']>, ParentType, ContextType>;
  pages?: Resolver<Array<ResolversTypes['SalesBoardPage']>, ParentType, ContextType>;
  unclassified?: Resolver<ResolversTypes['SalesBoardCount'], ParentType, ContextType>;
};

export type SalesBoardCountResolvers<ContextType = any, ParentType extends ResolversParentTypes['SalesBoardCount'] = ResolversParentTypes['SalesBoardCount']> = {
  columnId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  count?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  refundPending?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type SalesBoardPageResolvers<ContextType = any, ParentType extends ResolversParentTypes['SalesBoardPage'] = ResolversParentTypes['SalesBoardPage']> = {
  columnIds?: Resolver<Array<ResolversTypes['ID']>, ParentType, ContextType>;
  data?: Resolver<Array<ResolversTypes['StoreOrders']>, ParentType, ContextType>;
  pagination?: Resolver<ResolversTypes['Pagination'], ParentType, ContextType>;
};

export type SalesIndicatorsResolvers<ContextType = any, ParentType extends ResolversParentTypes['SalesIndicators'] = ResolversParentTypes['SalesIndicators']> = {
  asOf?: Resolver<ResolversTypes['SalesIndicatorsAsOf'], ParentType, ContextType>;
  averageTicketMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  cancelledSalesCount?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  cutoff?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  effectiveNetAmountMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  effectiveSalesCount?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  endAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  fullyRefundedSalesCount?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  grossSalesAmountMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  grossSalesCount?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  issues?: Resolver<Array<ResolversTypes['String']>, ParentType, ContextType>;
  netSalesAmountMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  partiallyRefundedSalesCount?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  pendingRefundAmountMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  refundAmountMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  refundCount?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  startAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  timezone?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  totalCollectedMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  totalRefundedMinor?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type SalesReconciliationReportResolvers<ContextType = any, ParentType extends ResolversParentTypes['SalesReconciliationReport'] = ResolversParentTypes['SalesReconciliationReport']> = {
  byDay?: Resolver<Array<ResolversTypes['ReconciliationGroup']>, ParentType, ContextType>;
  byDelivery?: Resolver<Array<ResolversTypes['ReconciliationGroup']>, ParentType, ContextType>;
  byPayment?: Resolver<Array<ResolversTypes['ReconciliationGroup']>, ParentType, ContextType>;
  channel?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  currency?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  from?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  generatedAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  rows?: Resolver<Array<ResolversTypes['ReconciliationRow']>, ParentType, ContextType>;
  scope?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  summary?: Resolver<ResolversTypes['ReconciliationSummary'], ParentType, ContextType>;
  timezone?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  to?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type SaveOrderWorkflowPayloadResolvers<ContextType = any, ParentType extends ResolversParentTypes['SaveOrderWorkflowPayload'] = ResolversParentTypes['SaveOrderWorkflowPayload']> = {
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  message?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  workflow?: Resolver<Maybe<ResolversTypes['OrderWorkflow']>, ParentType, ContextType>;
};

export type SendSaleReceiptWhatsappResultResolvers<ContextType = any, ParentType extends ResolversParentTypes['SendSaleReceiptWhatsappResult'] = ResolversParentTypes['SendSaleReceiptWhatsappResult']> = {
  message?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  phone?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  status?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type ShoppingCartResolvers<ContextType = any, ParentType extends ResolversParentTypes['ShoppingCart'] = ResolversParentTypes['ShoppingCart']> = {
  cantProducts?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  comments?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  createdAt?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
  getStore?: Resolver<Maybe<ResolversTypes['Store']>, ParentType, ContextType>;
  id?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  idStore?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  idUser?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  pId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  priceProduct?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  products?: Resolver<Maybe<ResolversTypes['ProductFood']>, ParentType, ContextType>;
  refCodePid?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  sState?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  shoppingCartId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  shoppingCartRefCode?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  tax?: Resolver<Maybe<ResolversTypes['SaleLineTax']>, ParentType, ContextType>;
  updatedAt?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
};

export type StockMovementSummaryResolvers<ContextType = any, ParentType extends ResolversParentTypes['StockMovementSummary'] = ResolversParentTypes['StockMovementSummary']> = {
  date?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  total_adjustment?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  total_in?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  total_out?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
};

export type StockReconciliationRowResolvers<ContextType = any, ParentType extends ResolversParentTypes['StockReconciliationRow'] = ResolversParentTypes['StockReconciliationRow']> = {
  difference?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  kardex?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  manageStock?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  pId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  pName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  stock?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type StockUpdatedByIdPayloadResolvers<ContextType = any, ParentType extends ResolversParentTypes['StockUpdatedByIdPayload'] = ResolversParentTypes['StockUpdatedByIdPayload']> = {
  event?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  meta?: Resolver<Maybe<ResolversTypes['JSON']>, ParentType, ContextType>;
  newStock?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  pId?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  previousStock?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type StoreResolvers<ContextType = any, ParentType extends ResolversParentTypes['Store'] = ResolversParentTypes['Store']> = {
  Image?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  ImageName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  NitStore?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  ULocation?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  Viaprincipal?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  addressStore?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  banner?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  cId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  catStore?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  cateStore?: Resolver<Maybe<ResolversTypes['CatStore']>, ParentType, ContextType>;
  city?: Resolver<Maybe<ResolversTypes['City']>, ParentType, ContextType>;
  createdAt?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
  ctId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  dId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  dailyGoal?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  deliveryTimeMinutes?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  department?: Resolver<Maybe<ResolversTypes['Department']>, ParentType, ContextType>;
  description?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  documentIdentifier?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  emailStore?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  getStoreSchedules?: Resolver<Maybe<Array<Maybe<ResolversTypes['StoreSchedule']>>>, ParentType, ContextType>;
  id?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  idStore?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  neighborhoodStore?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  open?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  pais?: Resolver<Maybe<ResolversTypes['Country']>, ParentType, ContextType>;
  scheduleOpenAll?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
  secVia?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  siteWeb?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  socialRaz?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  storeName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  storeOwner?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  storePhone?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  typeContribute?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  typeRegiments?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  uPhoNum?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  uState?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  upLat?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  upLon?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
};

export type StoreLegalProfileUpdateResponseResolvers<ContextType = any, ParentType extends ResolversParentTypes['StoreLegalProfileUpdateResponse'] = ResolversParentTypes['StoreLegalProfileUpdateResponse']> = {
  message?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  supersededCount?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  version?: Resolver<Maybe<ResolversTypes['StoreTaxProfileVersion']>, ParentType, ContextType>;
};

export type StoreLegalProfileViewResolvers<ContextType = any, ParentType extends ResolversParentTypes['StoreLegalProfileView'] = ResolversParentTypes['StoreLegalProfileView']> = {
  businessName?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  currentVersionId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  documentType?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  exemptProducer?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
  incResponsible?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
  isFranchise?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  personType?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  taxRegime?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  tradeName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  vatResponsible?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
  versions?: Resolver<Array<ResolversTypes['StoreTaxProfileVersion']>, ParentType, ContextType>;
};

export type StoreOrdersResolvers<ContextType = any, ParentType extends ResolversParentTypes['StoreOrders'] = ResolversParentTypes['StoreOrders']> = {
  boardColumnId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  boardStatusId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  cancellationSummary?: Resolver<Maybe<ResolversTypes['SaleCancellationView']>, ParentType, ContextType>;
  cashPaymentEvidence?: Resolver<Maybe<Array<ResolversTypes['SalePaymentEvidence']>>, ParentType, ContextType>;
  cashRounding?: Resolver<Maybe<ResolversTypes['SaleCashRounding']>, ParentType, ContextType>;
  change?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  channel?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  client?: Resolver<Maybe<ResolversTypes['Clients']>, ParentType, ContextType>;
  createdAt?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
  date?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
  discountAmount?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  discountType?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  discountValue?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  financials?: Resolver<Maybe<ResolversTypes['SaleFinancials']>, ParentType, ContextType>;
  getOneStore?: Resolver<Maybe<ResolversTypes['Store']>, ParentType, ContextType>;
  getUser?: Resolver<Maybe<ResolversTypes['User']>, ParentType, ContextType>;
  id?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  idStore?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  itemsCount?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  locationUser?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  netTotal?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  pCodeRef?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  pDatCre?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
  pDatMod?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
  pSState?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  payId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  paymentMethod?: Resolver<Maybe<ResolversTypes['PaymentMethod']>, ParentType, ContextType>;
  pdpId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  ppState?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  refundSummary?: Resolver<Maybe<ResolversTypes['SaleRefundAccounting']>, ParentType, ContextType>;
  saleAttendant?: Resolver<Maybe<ResolversTypes['SaleAttendant']>, ParentType, ContextType>;
  settlement?: Resolver<Maybe<ResolversTypes['SaleSettlement']>, ParentType, ContextType>;
  shoppingCartRefCode?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  shoppingCarts?: Resolver<Maybe<Array<Maybe<ResolversTypes['ShoppingCart']>>>, ParentType, ContextType>;
  status?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  statusOrder?: Resolver<Maybe<ResolversTypes['OrderStatusType']>, ParentType, ContextType>;
  store?: Resolver<Maybe<ResolversTypes['Store']>, ParentType, ContextType>;
  table?: Resolver<Maybe<ResolversTypes['SaleTable']>, ParentType, ContextType>;
  tableId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  tableSessionId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  taxAddedTotal?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  taxDeliveryTotal?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  taxEngineVersion?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  taxIncludedTotal?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  taxSummary?: Resolver<Maybe<Array<ResolversTypes['SaleTaxLine']>>, ParentType, ContextType>;
  tip?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  totalProductsPrice?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  totals?: Resolver<Maybe<Array<Maybe<ResolversTypes['OrderTotals']>>>, ParentType, ContextType>;
  unidProducts?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  updatedAt?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
  valueDelivery?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
};

export type StoreScheduleResolvers<ContextType = any, ParentType extends ResolversParentTypes['StoreSchedule'] = ResolversParentTypes['StoreSchedule']> = {
  id?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  idStore?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  schDay?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  schHoEnd?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  schHoSta?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  schId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  schState?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  store?: Resolver<Maybe<ResolversTypes['Store']>, ParentType, ContextType>;
};

export type StoreSetupDismissResponseResolvers<ContextType = any, ParentType extends ResolversParentTypes['StoreSetupDismissResponse'] = ResolversParentTypes['StoreSetupDismissResponse']> = {
  message?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type StoreSetupStatusResolvers<ContextType = any, ParentType extends ResolversParentTypes['StoreSetupStatus'] = ResolversParentTypes['StoreSetupStatus']> = {
  completed?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  dismissed?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  requiredComplete?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  steps?: Resolver<Array<ResolversTypes['StoreSetupStep']>, ParentType, ContextType>;
  total?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  usesRecipes?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
};

export type StoreSetupStepResolvers<ContextType = any, ParentType extends ResolversParentTypes['StoreSetupStep'] = ResolversParentTypes['StoreSetupStep']> = {
  count?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  done?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  isDefault?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  key?: Resolver<ResolversTypes['StoreSetupStepKey'], ParentType, ContextType>;
  missing?: Resolver<Array<ResolversTypes['StoreSetupMissing']>, ParentType, ContextType>;
  required?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type StoreTableResolvers<ContextType = any, ParentType extends ResolversParentTypes['StoreTable'] = ResolversParentTypes['StoreTable']> = {
  createdAt?: Resolver<ResolversTypes['DateTime'], ParentType, ContextType>;
  seats?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  section?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  tableId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  tableName?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  tableState?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  updatedAt?: Resolver<ResolversTypes['DateTime'], ParentType, ContextType>;
};

export type StoreTablesResponseResolvers<ContextType = any, ParentType extends ResolversParentTypes['StoreTablesResponse'] = ResolversParentTypes['StoreTablesResponse']> = {
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  data?: Resolver<Maybe<Array<ResolversTypes['StoreTable']>>, ParentType, ContextType>;
  errors?: Resolver<Maybe<Array<Maybe<ResolversTypes['errors']>>>, ParentType, ContextType>;
  message?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type StoreTaxProfileResolvers<ContextType = any, ParentType extends ResolversParentTypes['StoreTaxProfile'] = ResolversParentTypes['StoreTaxProfile']> = {
  activity?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  activitySource?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  defaultTaxCode?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  deliveryTaxable?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  exemptProducer?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
  incResponsible?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
  pricesIncludeTax?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
  primaryActivityCode?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  primaryActivityName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  regime?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  regimeSource?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  taxEnabled?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  vatResponsible?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
};

export type StoreTaxProfileVersionResolvers<ContextType = any, ParentType extends ResolversParentTypes['StoreTaxProfileVersion'] = ResolversParentTypes['StoreTaxProfileVersion']> = {
  actorId?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  createdAt?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  effectiveFrom?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  exemptProducer?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
  incResponsible?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
  isFranchise?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  previousTaxRegime?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  reason?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  status?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  stpvId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  taxRegime?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  tradeName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  vatResponsible?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
};

export type SubModuleResolvers<ContextType = any, ParentType extends ResolversParentTypes['SubModule'] = ResolversParentTypes['SubModule']> = {
  smIcon?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  smId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  smName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  smPath?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  smState?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  view?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
};

export type SubscriptionResolvers<ContextType = any, ParentType extends ResolversParentTypes['Subscription'] = ResolversParentTypes['Subscription']> = {
  StockUpdatedAll?: SubscriptionResolver<Maybe<ResolversTypes['StockUpdatedByIdPayload']>, "StockUpdatedAll", ParentType, ContextType, Partial<SubscriptionStockUpdatedAllArgs>>;
  StockUpdatedById?: SubscriptionResolver<ResolversTypes['StockUpdatedByIdPayload'], "StockUpdatedById", ParentType, ContextType, Partial<SubscriptionStockUpdatedByIdArgs>>;
  messageCreated?: SubscriptionResolver<Maybe<ResolversTypes['User']>, "messageCreated", ParentType, ContextType, RequireFields<SubscriptionMessageCreatedArgs, 'chatId'>>;
  newStore?: SubscriptionResolver<Maybe<ResolversTypes['Store']>, "newStore", ParentType, ContextType>;
  numberIncremented?: SubscriptionResolver<Maybe<ResolversTypes['Int']>, "numberIncremented", ParentType, ContextType>;
  productImportProgress?: SubscriptionResolver<ResolversTypes['ProductImportProgress'], "productImportProgress", ParentType, ContextType, RequireFields<SubscriptionProductImportProgressArgs, 'jobId'>>;
};

export type SupplierCreditNoteResolvers<ContextType = any, ParentType extends ResolversParentTypes['SupplierCreditNote'] = ResolversParentTypes['SupplierCreditNote']> = {
  base?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  deductible?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  docNumber?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  invoiceId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  issueDate?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  lines?: Resolver<Array<ResolversTypes['SupplierCreditNoteLine']>, ParentType, ContextType>;
  number?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  reason?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  tax?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  thirdPartyId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  total?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type SupplierCreditNoteLineResolvers<ContextType = any, ParentType extends ResolversParentTypes['SupplierCreditNoteLine'] = ResolversParentTypes['SupplierCreditNoteLine']> = {
  base?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  inStock?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  invoiceLineId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  qty?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  sold?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  tax?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  unitId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
};

export type SupplierCreditNotePayloadResolvers<ContextType = any, ParentType extends ResolversParentTypes['SupplierCreditNotePayload'] = ResolversParentTypes['SupplierCreditNotePayload']> = {
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  creditNote?: Resolver<Maybe<ResolversTypes['SupplierCreditNote']>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type SupplierCreditNotesPayloadResolvers<ContextType = any, ParentType extends ResolversParentTypes['SupplierCreditNotesPayload'] = ResolversParentTypes['SupplierCreditNotesPayload']> = {
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  items?: Resolver<Array<ResolversTypes['SupplierCreditNote']>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type SupplierInvoiceResolvers<ContextType = any, ParentType extends ResolversParentTypes['SupplierInvoice'] = ResolversParentTypes['SupplierInvoice']> = {
  accountingDate?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  balance?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  createdBy?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  credited?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  cufe?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  deductible?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  docKind?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  docNumber?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  docPrefix?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  dueDate?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  issueDate?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  lines?: Resolver<Array<ResolversTypes['SupplierInvoiceLine']>, ParentType, ContextType>;
  nonRecoverable?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  notes?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  number?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  paid?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  status?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  subtotal?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  supplierName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  tax?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  thirdPartyId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  total?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  voidReason?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  voidedAt?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  voidedBy?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
};

export type SupplierInvoiceLineResolvers<ContextType = any, ParentType extends ResolversParentTypes['SupplierInvoiceLine'] = ResolversParentTypes['SupplierInvoiceLine']> = {
  base?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  costAdjustment?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  deductReason?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  deductible?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  destination?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  lineNo?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  nonRecoverable?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  provisional?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  qty?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  receiptLineId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  soldAdjustment?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  tax?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  taxCode?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  unitId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  unitName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  unitPrice?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  unitType?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type SupplierInvoicePayloadResolvers<ContextType = any, ParentType extends ResolversParentTypes['SupplierInvoicePayload'] = ResolversParentTypes['SupplierInvoicePayload']> = {
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  invoice?: Resolver<Maybe<ResolversTypes['SupplierInvoice']>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type SupplierInvoiceSummaryResolvers<ContextType = any, ParentType extends ResolversParentTypes['SupplierInvoiceSummary'] = ResolversParentTypes['SupplierInvoiceSummary']> = {
  asOf?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  dueSoonBalance?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  dueSoonCount?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  dueSoonDays?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  openBalance?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  openCount?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  overdueBalance?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  overdueCount?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type SupplierInvoiceSummaryPayloadResolvers<ContextType = any, ParentType extends ResolversParentTypes['SupplierInvoiceSummaryPayload'] = ResolversParentTypes['SupplierInvoiceSummaryPayload']> = {
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  summary?: Resolver<Maybe<ResolversTypes['SupplierInvoiceSummary']>, ParentType, ContextType>;
};

export type SupplierInvoiceTaxPreviewResolvers<ContextType = any, ParentType extends ResolversParentTypes['SupplierInvoiceTaxPreview'] = ResolversParentTypes['SupplierInvoiceTaxPreview']> = {
  deductible?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  excludedTax?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  lines?: Resolver<Array<ResolversTypes['SupplierInvoiceTaxPreviewLine']>, ParentType, ContextType>;
  nonRecoverable?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  pendingTax?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  provisional?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  subtotal?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  supplierVatResponsible?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
  tax?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  tolerance?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  total?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type SupplierInvoiceTaxPreviewLineResolvers<ContextType = any, ParentType extends ResolversParentTypes['SupplierInvoiceTaxPreviewLine'] = ResolversParentTypes['SupplierInvoiceTaxPreviewLine']> = {
  base?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  computed?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  declared?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  deductReason?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  deductible?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  destinationRequired?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  difference?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  issue?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  key?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  nonRecoverable?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  tax?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  withinTolerance?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type SupplierInvoiceTaxPreviewPayloadResolvers<ContextType = any, ParentType extends ResolversParentTypes['SupplierInvoiceTaxPreviewPayload'] = ResolversParentTypes['SupplierInvoiceTaxPreviewPayload']> = {
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  preview?: Resolver<Maybe<ResolversTypes['SupplierInvoiceTaxPreview']>, ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type SupplierInvoicesPayloadResolvers<ContextType = any, ParentType extends ResolversParentTypes['SupplierInvoicesPayload'] = ResolversParentTypes['SupplierInvoicesPayload']> = {
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  items?: Resolver<Array<ResolversTypes['SupplierInvoice']>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  total?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type SupplierPayableResolvers<ContextType = any, ParentType extends ResolversParentTypes['SupplierPayable'] = ResolversParentTypes['SupplierPayable']> = {
  advances?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  current?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  days1to30?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  days31to60?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  days61to90?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  document?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  expenseCount?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  invoiceCount?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  ledgerAdvances?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  ledgerPayable?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  oldestDueDate?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  openInvoices?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  over90?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  overdue?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  reconciled?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  supplierName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  thirdPartyId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  tradeName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
};

export type SupplierPayablesPayloadResolvers<ContextType = any, ParentType extends ResolversParentTypes['SupplierPayablesPayload'] = ResolversParentTypes['SupplierPayablesPayload']> = {
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  items?: Resolver<Array<ResolversTypes['SupplierPayable']>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  summary?: Resolver<Maybe<ResolversTypes['SupplierPayablesSummary']>, ParentType, ContextType>;
  total?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type SupplierPayablesSummaryResolvers<ContextType = any, ParentType extends ResolversParentTypes['SupplierPayablesSummary'] = ResolversParentTypes['SupplierPayablesSummary']> = {
  advances?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  current?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  days1to30?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  days31to60?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  days61to90?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  over90?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  overdue?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  suppliersWithAdvances?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  suppliersWithBalance?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  total?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  unreconciled?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type SupplierPaymentResolvers<ContextType = any, ParentType extends ResolversParentTypes['SupplierPayment'] = ResolversParentTypes['SupplierPayment']> = {
  accountingDate?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  amount?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  applications?: Resolver<Array<ResolversTypes['SupplierPaymentApplication']>, ParentType, ContextType>;
  applied?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  createdBy?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  method?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  number?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  reference?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  status?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  supplierName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  thirdPartyId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  unapplied?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  voidReason?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
};

export type SupplierPaymentApplicationResolvers<ContextType = any, ParentType extends ResolversParentTypes['SupplierPaymentApplication'] = ResolversParentTypes['SupplierPaymentApplication']> = {
  amount?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  invoiceId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  invoiceNumber?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  status?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type SupplierPaymentPayloadResolvers<ContextType = any, ParentType extends ResolversParentTypes['SupplierPaymentPayload'] = ResolversParentTypes['SupplierPaymentPayload']> = {
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  payment?: Resolver<Maybe<ResolversTypes['SupplierPayment']>, ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type SupplierPaymentsPayloadResolvers<ContextType = any, ParentType extends ResolversParentTypes['SupplierPaymentsPayload'] = ResolversParentTypes['SupplierPaymentsPayload']> = {
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  items?: Resolver<Array<ResolversTypes['SupplierPayment']>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  total?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type SupplierProductResolvers<ContextType = any, ParentType extends ResolversParentTypes['SupplierProduct'] = ResolversParentTypes['SupplierProduct']> = {
  conversionFactor?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  lastCost?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  preferred?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  purchaseUnit?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  supplierName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  supplierSku?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  thirdPartyId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  unitId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  unitName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  unitType?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  updatedAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type SupplierProductCandidateResolvers<ContextType = any, ParentType extends ResolversParentTypes['SupplierProductCandidate'] = ResolversParentTypes['SupplierProductCandidate']> = {
  barcode?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  categoryId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  categoryName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  image?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  linked?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  name?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  sku?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
};

export type SupplierProductCandidatePageResolvers<ContextType = any, ParentType extends ResolversParentTypes['SupplierProductCandidatePage'] = ResolversParentTypes['SupplierProductCandidatePage']> = {
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  items?: Resolver<Array<ResolversTypes['SupplierProductCandidate']>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  nextCursor?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type SupplierProductCountResolvers<ContextType = any, ParentType extends ResolversParentTypes['SupplierProductCount'] = ResolversParentTypes['SupplierProductCount']> = {
  thirdPartyId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  total?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type SupplierProductCountListResolvers<ContextType = any, ParentType extends ResolversParentTypes['SupplierProductCountList'] = ResolversParentTypes['SupplierProductCountList']> = {
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  items?: Resolver<Array<ResolversTypes['SupplierProductCount']>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type SupplierProductListResolvers<ContextType = any, ParentType extends ResolversParentTypes['SupplierProductList'] = ResolversParentTypes['SupplierProductList']> = {
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  items?: Resolver<Array<ResolversTypes['SupplierProduct']>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  total?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type SupplierProductPayloadResolvers<ContextType = any, ParentType extends ResolversParentTypes['SupplierProductPayload'] = ResolversParentTypes['SupplierProductPayload']> = {
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  supplierProduct?: Resolver<Maybe<ResolversTypes['SupplierProduct']>, ParentType, ContextType>;
};

export type TableAssigneeResolvers<ContextType = any, ParentType extends ResolversParentTypes['TableAssignee'] = ResolversParentTypes['TableAssignee']> = {
  name?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  userId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
};

export type TableResponseResolvers<ContextType = any, ParentType extends ResolversParentTypes['TableResponse'] = ResolversParentTypes['TableResponse']> = {
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  data?: Resolver<Maybe<ResolversTypes['StoreTable']>, ParentType, ContextType>;
  errors?: Resolver<Maybe<Array<Maybe<ResolversTypes['errors']>>>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  success?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
};

export type TableSessionResolvers<ContextType = any, ParentType extends ResolversParentTypes['TableSession'] = ResolversParentTypes['TableSession']> = {
  assignedTo?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  cancelReason?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  clientId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  closedAt?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  closedBy?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  consumedTotal?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  guests?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  itemCount?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  items?: Resolver<Array<ResolversTypes['TableSessionItem']>, ParentType, ContextType>;
  mergedIntoSessionId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  note?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  openedAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  openedBy?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  orderCount?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  paidTotal?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  pendingTotal?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  saleId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  saleReference?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  sessionId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  settledTotal?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  status?: Resolver<ResolversTypes['TableSessionStatus'], ParentType, ContextType>;
  tableId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  tables?: Resolver<Maybe<Array<ResolversTypes['GroupTable']>>, ParentType, ContextType>;
  updatedAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  version?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type TableSessionExtraResolvers<ContextType = any, ParentType extends ResolversParentTypes['TableSessionExtra'] = ResolversParentTypes['TableSessionExtra']> = {
  exPid?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  name?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  quantity?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  unitPrice?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type TableSessionItemResolvers<ContextType = any, ParentType extends ResolversParentTypes['TableSessionItem'] = ResolversParentTypes['TableSessionItem']> = {
  addedAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  addedBy?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  comment?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  extras?: Resolver<Array<ResolversTypes['TableSessionExtra']>, ParentType, ContextType>;
  itemId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  lineTotal?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  optionals?: Resolver<Maybe<ResolversTypes['JSON']>, ParentType, ContextType>;
  orderNumber?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  pId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  product?: Resolver<Maybe<ResolversTypes['ProductFood']>, ParentType, ContextType>;
  productCategory?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  productName?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  quantity?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  status?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  unitPrice?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  voidReason?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  voidedAt?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  voidedBy?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
};

export type TableSessionResultResolvers<ContextType = any, ParentType extends ResolversParentTypes['TableSessionResult'] = ResolversParentTypes['TableSessionResult']> = {
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  details?: Resolver<Maybe<ResolversTypes['JSON']>, ParentType, ContextType>;
  message?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  session?: Resolver<Maybe<ResolversTypes['TableSession']>, ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type TagsProductResolvers<ContextType = any, ParentType extends ResolversParentTypes['TagsProduct'] = ResolversParentTypes['TagsProduct']> = {
  aName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  idStore?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  idUser?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  nameTag?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  pId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  state?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  tgId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
};

export type TaxActivityRowResolvers<ContextType = any, ParentType extends ResolversParentTypes['TaxActivityRow'] = ResolversParentTypes['TaxActivityRow']> = {
  activityCode?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  activityName?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  concept?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  eaId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  family?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  label?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  rate?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  saleCount?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  salesBase?: Resolver<ResolversTypes['Money'], ParentType, ContextType>;
  salesTax?: Resolver<ResolversTypes['Money'], ParentType, ContextType>;
  taxCode?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type TaxCategoryResolvers<ContextType = any, ParentType extends ResolversParentTypes['TaxCategory'] = ResolversParentTypes['TaxCategory']> = {
  alert?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  alertUntil?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  amountPerUnit?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  code?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  deductible?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  dianCode?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  family?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  kind?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  label?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  rate?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
};

export type TaxCodeCountResolvers<ContextType = any, ParentType extends ResolversParentTypes['TaxCodeCount'] = ResolversParentTypes['TaxCodeCount']> = {
  code?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  count?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type TaxFamilyTotalResolvers<ContextType = any, ParentType extends ResolversParentTypes['TaxFamilyTotal'] = ResolversParentTypes['TaxFamilyTotal']> = {
  family?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  netTax?: Resolver<ResolversTypes['Money'], ParentType, ContextType>;
};

export type TaxProfileImpactResolvers<ContextType = any, ParentType extends ResolversParentTypes['TaxProfileImpact'] = ResolversParentTypes['TaxProfileImpact']> = {
  after?: Resolver<Array<ResolversTypes['TaxCodeCount']>, ParentType, ContextType>;
  before?: Resolver<Array<ResolversTypes['TaxCodeCount']>, ParentType, ContextType>;
  changed?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  total?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type TaxReconciliationResolvers<ContextType = any, ParentType extends ResolversParentTypes['TaxReconciliation'] = ResolversParentTypes['TaxReconciliation']> = {
  balanced?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  explanation?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  lines?: Resolver<Array<ResolversTypes['TaxReconciliationLine']>, ParentType, ContextType>;
  warning?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
};

export type TaxReconciliationLineResolvers<ContextType = any, ParentType extends ResolversParentTypes['TaxReconciliationLine'] = ResolversParentTypes['TaxReconciliationLine']> = {
  accountCode?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  concept?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  difference?: Resolver<ResolversTypes['Money'], ParentType, ContextType>;
  families?: Resolver<Array<ResolversTypes['String']>, ParentType, ContextType>;
  ledgerNetTax?: Resolver<ResolversTypes['Money'], ParentType, ContextType>;
  reportNetTax?: Resolver<ResolversTypes['Money'], ParentType, ContextType>;
  timingAdjustment?: Resolver<Maybe<ResolversTypes['Money']>, ParentType, ContextType>;
  unexplainedDifference?: Resolver<Maybe<ResolversTypes['Money']>, ParentType, ContextType>;
};

export type TaxReportResolvers<ContextType = any, ParentType extends ResolversParentTypes['TaxReport'] = ResolversParentTypes['TaxReport']> = {
  byActivity?: Resolver<Maybe<Array<ResolversTypes['TaxActivityRow']>>, ParentType, ContextType>;
  from?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  reconciliation?: Resolver<Maybe<ResolversTypes['TaxReconciliation']>, ParentType, ContextType>;
  refundsIncluded?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  rows?: Resolver<Array<ResolversTypes['TaxReportRow']>, ParentType, ContextType>;
  to?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  totals?: Resolver<ResolversTypes['TaxReportTotals'], ParentType, ContextType>;
  unclassified?: Resolver<Maybe<ResolversTypes['TaxUnclassifiedSummary']>, ParentType, ContextType>;
};

export type TaxReportRowResolvers<ContextType = any, ParentType extends ResolversParentTypes['TaxReportRow'] = ResolversParentTypes['TaxReportRow']> = {
  family?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  kind?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  label?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  netBase?: Resolver<ResolversTypes['Money'], ParentType, ContextType>;
  netTax?: Resolver<ResolversTypes['Money'], ParentType, ContextType>;
  rate?: Resolver<ResolversTypes['Float'], ParentType, ContextType>;
  refundBase?: Resolver<ResolversTypes['Money'], ParentType, ContextType>;
  refundTax?: Resolver<ResolversTypes['Money'], ParentType, ContextType>;
  saleCount?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  salesBase?: Resolver<ResolversTypes['Money'], ParentType, ContextType>;
  salesTax?: Resolver<ResolversTypes['Money'], ParentType, ContextType>;
  taxCode?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type TaxReportTotalsResolvers<ContextType = any, ParentType extends ResolversParentTypes['TaxReportTotals'] = ResolversParentTypes['TaxReportTotals']> = {
  byFamily?: Resolver<Array<ResolversTypes['TaxFamilyTotal']>, ParentType, ContextType>;
  netBase?: Resolver<ResolversTypes['Money'], ParentType, ContextType>;
  netTax?: Resolver<ResolversTypes['Money'], ParentType, ContextType>;
};

export type TaxUnclassifiedSummaryResolvers<ContextType = any, ParentType extends ResolversParentTypes['TaxUnclassifiedSummary'] = ResolversParentTypes['TaxUnclassifiedSummary']> = {
  base?: Resolver<ResolversTypes['Money'], ParentType, ContextType>;
  label?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  lineCount?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  saleCount?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type ThirdPartyResolvers<ContextType = any, ParentType extends ResolversParentTypes['ThirdParty'] = ResolversParentTypes['ThirdParty']> = {
  address?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  contactName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  createdAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  currentProfile?: Resolver<Maybe<ResolversTypes['ThirdPartyTaxProfile']>, ParentType, ContextType>;
  docNumber?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  docType?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  dv?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  email?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  isCustomer?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  isSupplier?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  kind?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  municipalityCode?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  name?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  notes?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  paymentTermDays?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  phone?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  status?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  tradeName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  updatedAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type ThirdPartyPageResolvers<ContextType = any, ParentType extends ResolversParentTypes['ThirdPartyPage'] = ResolversParentTypes['ThirdPartyPage']> = {
  activeTotal?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  archivedTotal?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  items?: Resolver<Array<ResolversTypes['ThirdParty']>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  total?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type ThirdPartyPayloadResolvers<ContextType = any, ParentType extends ResolversParentTypes['ThirdPartyPayload'] = ResolversParentTypes['ThirdPartyPayload']> = {
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  thirdParty?: Resolver<Maybe<ResolversTypes['ThirdParty']>, ParentType, ContextType>;
};

export type ThirdPartyProfilesPayloadResolvers<ContextType = any, ParentType extends ResolversParentTypes['ThirdPartyProfilesPayload'] = ResolversParentTypes['ThirdPartyProfilesPayload']> = {
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  profiles?: Resolver<Array<ResolversTypes['ThirdPartyTaxProfile']>, ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type ThirdPartyTaxProfileResolvers<ContextType = any, ParentType extends ResolversParentTypes['ThirdPartyTaxProfile'] = ResolversParentTypes['ThirdPartyTaxProfile']> = {
  actorId?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  createdAt?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  incResponsible?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  invoicingObligation?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  largeTaxpayer?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  reason?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  selfWithholder?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  simpleRegime?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  validFrom?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  validTo?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  vatResponsible?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type TotalSalesResultResolvers<ContextType = any, ParentType extends ResolversParentTypes['TotalSalesResult'] = ResolversParentTypes['TotalSalesResult']> = {
  message?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  netTotal?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  totalDiscount?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  totalRefunds?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  totalSales?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
};

export type TransferStoreOwnershipNewOwnerResolvers<ContextType = any, ParentType extends ResolversParentTypes['TransferStoreOwnershipNewOwner'] = ResolversParentTypes['TransferStoreOwnershipNewOwner']> = {
  email?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  name?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  userId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
};

export type TransferStoreOwnershipResultResolvers<ContextType = any, ParentType extends ResolversParentTypes['TransferStoreOwnershipResult'] = ResolversParentTypes['TransferStoreOwnershipResult']> = {
  idStore?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  newOwner?: Resolver<ResolversTypes['TransferStoreOwnershipNewOwner'], ParentType, ContextType>;
  previousOwnerKeepsAccess?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type TrialBalanceResolvers<ContextType = any, ParentType extends ResolversParentTypes['TrialBalance'] = ResolversParentTypes['TrialBalance']> = {
  alerts?: Resolver<Array<ResolversTypes['MoneyAlert']>, ParentType, ContextType>;
  balanced?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  from?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  rows?: Resolver<Array<ResolversTypes['TrialBalanceRow']>, ParentType, ContextType>;
  to?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  totalCredit?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  totalDebit?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type TrialBalanceRowResolvers<ContextType = any, ParentType extends ResolversParentTypes['TrialBalanceRow'] = ResolversParentTypes['TrialBalanceRow']> = {
  accountId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  code?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  credit?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  creditBalance?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  debit?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  debitBalance?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  name?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  type?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type TypeFeatureResolvers<ContextType = any, ParentType extends ResolversParentTypes['TypeFeature'] = ResolversParentTypes['TypeFeature']> = {
  thpDatCre?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  thpDatMod?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  thpIcon?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  thpId?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  thpName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  thpState?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
};

export type UnclassifiedProductsPageResolvers<ContextType = any, ParentType extends ResolversParentTypes['UnclassifiedProductsPage'] = ResolversParentTypes['UnclassifiedProductsPage']> = {
  inheritedTaxCode?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  max?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  page?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  products?: Resolver<Array<ResolversTypes['ProductFood']>, ParentType, ContextType>;
  taxEnabled?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  total?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type UnprofitableProductResolvers<ContextType = any, ParentType extends ResolversParentTypes['UnprofitableProduct'] = ResolversParentTypes['UnprofitableProduct']> = {
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  marginPct?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  name?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  profit?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  verdict?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type UnprofitableProductsResolvers<ContextType = any, ParentType extends ResolversParentTypes['UnprofitableProducts'] = ResolversParentTypes['UnprofitableProducts']> = {
  items?: Resolver<Array<ResolversTypes['UnprofitableProduct']>, ParentType, ContextType>;
  taxedPeriod?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  total?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  unknown?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type UpdateModuleOrderPayloadResolvers<ContextType = any, ParentType extends ResolversParentTypes['UpdateModuleOrderPayload'] = ResolversParentTypes['UpdateModuleOrderPayload']> = {
  errors?: Resolver<Maybe<Array<Maybe<ResolversTypes['errors']>>>, ParentType, ContextType>;
  message?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  modules?: Resolver<Maybe<Array<Maybe<ResolversTypes['Module']>>>, ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type UpdateRoleResponseResolvers<ContextType = any, ParentType extends ResolversParentTypes['UpdateRoleResponse'] = ResolversParentTypes['UpdateRoleResponse']> = {
  affectedCount?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  data?: Resolver<Maybe<ResolversTypes['Roles']>, ParentType, ContextType>;
  errors?: Resolver<Maybe<Array<Maybe<ResolversTypes['errors']>>>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  success?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
};

export interface UploadScalarConfig extends GraphQLScalarTypeConfig<ResolversTypes['Upload'], any> {
  name: 'Upload';
}

export type UserResolvers<ContextType = any, ParentType extends ResolversParentTypes['User'] = ResolversParentTypes['User']> = {
  ULocation?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  associateStore?: Resolver<Maybe<ResolversTypes['JSON']>, ParentType, ContextType>;
  avatar?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  createdAt?: Resolver<ResolversTypes['DateTime'], ParentType, ContextType>;
  description?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  email?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  idRole?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  lastName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  name?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  password?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  role?: Resolver<Maybe<ResolversTypes['Roles']>, ParentType, ContextType>;
  siteWeb?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  uPhoNum?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  uState?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  uToken?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  upIdeDoc?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  upLat?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  upLon?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  updatedAt?: Resolver<ResolversTypes['DateTime'], ParentType, ContextType>;
  username?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
};

export type WeeklyStockChangeResolvers<ContextType = any, ParentType extends ResolversParentTypes['WeeklyStockChange'] = ResolversParentTypes['WeeklyStockChange']> = {
  comparisonStatus?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  historyPartial?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  isCurrent?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  isPartial?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  percentageChange?: Resolver<Maybe<ResolversTypes['Float']>, ParentType, ContextType>;
  prevTotalOut?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  totalOut?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  weekEnd?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  weekStart?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
};

export type WhatsappCampaignResultResolvers<ContextType = any, ParentType extends ResolversParentTypes['WhatsappCampaignResult'] = ResolversParentTypes['WhatsappCampaignResult']> = {
  campaignId?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  message?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  queued?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  totalContacts?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
};

export type WhatsappContactResolvers<ContextType = any, ParentType extends ResolversParentTypes['WhatsappContact'] = ResolversParentTypes['WhatsappContact']> = {
  alreadyClient?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  displayPhone?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  name?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  phone?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  pushname?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  saved?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type WhatsappContactImportResultResolvers<ContextType = any, ParentType extends ResolversParentTypes['WhatsappContactImportResult'] = ResolversParentTypes['WhatsappContactImportResult']> = {
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  created?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  invalid?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  message?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  skipped?: Resolver<ResolversTypes['Int'], ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type WhatsappContactsResultResolvers<ContextType = any, ParentType extends ResolversParentTypes['WhatsappContactsResult'] = ResolversParentTypes['WhatsappContactsResult']> = {
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  contacts?: Resolver<Array<ResolversTypes['WhatsappContact']>, ParentType, ContextType>;
  message?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type WhatsappRecipientResolvers<ContextType = any, ParentType extends ResolversParentTypes['WhatsappRecipient'] = ResolversParentTypes['WhatsappRecipient']> = {
  displayPhone?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  name?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  phone?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  saved?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
  sendable?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type WhatsappRecipientsResultResolvers<ContextType = any, ParentType extends ResolversParentTypes['WhatsappRecipientsResult'] = ResolversParentTypes['WhatsappRecipientsResult']> = {
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  message?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  recipients?: Resolver<Array<ResolversTypes['WhatsappRecipient']>, ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  truncated?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type WhatsappSendResultResolvers<ContextType = any, ParentType extends ResolversParentTypes['WhatsappSendResult'] = ResolversParentTypes['WhatsappSendResult']> = {
  code?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  message?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  success?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
};

export type WhatsappSenderResolvers<ContextType = any, ParentType extends ResolversParentTypes['WhatsappSender'] = ResolversParentTypes['WhatsappSender']> = {
  canManage?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  failureKind?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  health?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  id?: Resolver<ResolversTypes['ID'], ParentType, ContextType>;
  incomingMessages?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  label?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
  lastStatusAt?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
  linked?: Resolver<Maybe<ResolversTypes['Boolean']>, ParentType, ContextType>;
  nextRetryAt?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  notice?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  outgoingMessages?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  phase?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  phone?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  qr?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  qrGeneration?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  ready?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  reauthRequired?: Resolver<ResolversTypes['Boolean'], ParentType, ContextType>;
  scope?: Resolver<ResolversTypes['WhatsappSessionScope'], ParentType, ContextType>;
  status?: Resolver<ResolversTypes['String'], ParentType, ContextType>;
};

export type CatProductsResolvers<ContextType = any, ParentType extends ResolversParentTypes['catProducts'] = ResolversParentTypes['catProducts']> = {
  ProDescription?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  ProImage?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  carProId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  createdAt?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
  eaId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  idStore?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  pName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  pState?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  taxCode?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  updatedAt?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
};

export type CatProductsWithProductResolvers<ContextType = any, ParentType extends ResolversParentTypes['catProductsWithProduct'] = ResolversParentTypes['catProductsWithProduct']> = {
  ProDescription?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  ProImage?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  carProId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  createdAt?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
  eaId?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  idStore?: Resolver<Maybe<ResolversTypes['ID']>, ParentType, ContextType>;
  pName?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  pState?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  productFoodsAll?: Resolver<Maybe<Array<Maybe<ResolversTypes['ProductFood']>>>, ParentType, ContextType>;
  taxCode?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  totalCount?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  updatedAt?: Resolver<Maybe<ResolversTypes['DateTime']>, ParentType, ContextType>;
};

export type ContextErrorResolvers<ContextType = any, ParentType extends ResolversParentTypes['contextError'] = ResolversParentTypes['contextError']> = {
  key?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  label?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  limit?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  name?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  onHand?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  pId?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  reserved?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
  unitType?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  value?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
};

export type CustomTotalAndCatProductsWithProductResolvers<ContextType = any, ParentType extends ResolversParentTypes['customTotalAndCatProductsWithProduct'] = ResolversParentTypes['customTotalAndCatProductsWithProduct']> = {
  catProductsWithProduct?: Resolver<Maybe<Array<Maybe<ResolversTypes['catProductsWithProduct']>>>, ParentType, ContextType>;
  totalCount?: Resolver<Maybe<ResolversTypes['Int']>, ParentType, ContextType>;
};

export type ErrorsResolvers<ContextType = any, ParentType extends ResolversParentTypes['errors'] = ResolversParentTypes['errors']> = {
  context?: Resolver<Maybe<ResolversTypes['contextError']>, ParentType, ContextType>;
  message?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
  path?: Resolver<Maybe<Array<Maybe<ResolversTypes['String']>>>, ParentType, ContextType>;
  type?: Resolver<Maybe<ResolversTypes['String']>, ParentType, ContextType>;
};

export type Resolvers<ContextType = any> = {
  AcceptInvitationResponse?: AcceptInvitationResponseResolvers<ContextType>;
  AccessRole?: AccessRoleResolvers<ContextType>;
  AccountingAccount?: AccountingAccountResolvers<ContextType>;
  AddOrderNotePayload?: AddOrderNotePayloadResolvers<ContextType>;
  AdjustInventoryStockResult?: AdjustInventoryStockResultResolvers<ContextType>;
  AppConfiguration?: AppConfigurationResolvers<ContextType>;
  Area?: AreaResolvers<ContextType>;
  AuthPayload?: AuthPayloadResolvers<ContextType>;
  AvailableProduct?: AvailableProductResolvers<ContextType>;
  CashCountHistoryView?: CashCountHistoryViewResolvers<ContextType>;
  CashCountView?: CashCountViewResolvers<ContextType>;
  CashManagementContext?: CashManagementContextResolvers<ContextType>;
  CashMovementGroup?: CashMovementGroupResolvers<ContextType>;
  CashMovementView?: CashMovementViewResolvers<ContextType>;
  CashPaymentGroup?: CashPaymentGroupResolvers<ContextType>;
  CashPaymentMethodView?: CashPaymentMethodViewResolvers<ContextType>;
  CashRegisterView?: CashRegisterViewResolvers<ContextType>;
  CashSchemaStatus?: CashSchemaStatusResolvers<ContextType>;
  CashSessionPaymentPolicy?: CashSessionPaymentPolicyResolvers<ContextType>;
  CashSessionReconciliation?: CashSessionReconciliationResolvers<ContextType>;
  CashSessionView?: CashSessionViewResolvers<ContextType>;
  CashUnlinkedSale?: CashUnlinkedSaleResolvers<ContextType>;
  CashUnlinkedSales?: CashUnlinkedSalesResolvers<ContextType>;
  CatStore?: CatStoreResolvers<ContextType>;
  CatalogImage?: CatalogImageResolvers<ContextType>;
  CatalogImagesResponse?: CatalogImagesResponseResolvers<ContextType>;
  CategoryPaginationMeta?: CategoryPaginationMetaResolvers<ContextType>;
  CategoryProductImage?: CategoryProductImageResolvers<ContextType>;
  CategoryProductsPaginatedResult?: CategoryProductsPaginatedResultResolvers<ContextType>;
  City?: CityResolvers<ContextType>;
  ClientMutationResponse?: ClientMutationResponseResolvers<ContextType>;
  ClientStatusCounts?: ClientStatusCountsResolvers<ContextType>;
  Clients?: ClientsResolvers<ContextType>;
  ConfigurationBulkMutationResponse?: ConfigurationBulkMutationResponseResolvers<ContextType>;
  ConfigurationEvent?: ConfigurationEventResolvers<ContextType>;
  ConfigurationMutationResponse?: ConfigurationMutationResponseResolvers<ContextType>;
  ConfigurationResetResponse?: ConfigurationResetResponseResolvers<ContextType>;
  Country?: CountryResolvers<ContextType>;
  CreateRoleResponse?: CreateRoleResponseResolvers<ContextType>;
  DashboardCategorySlice?: DashboardCategorySliceResolvers<ContextType>;
  DashboardComponent?: DashboardComponentResolvers<ContextType>;
  DashboardKpiMetric?: DashboardKpiMetricResolvers<ContextType>;
  DashboardMetricCoverage?: DashboardMetricCoverageResolvers<ContextType>;
  DashboardMetricDefinition?: DashboardMetricDefinitionResolvers<ContextType>;
  DashboardMetricTotal?: DashboardMetricTotalResolvers<ContextType>;
  DashboardMetricValue?: DashboardMetricValueResolvers<ContextType>;
  DashboardProfitability?: DashboardProfitabilityResolvers<ContextType>;
  DashboardProfitabilityRow?: DashboardProfitabilityRowResolvers<ContextType>;
  DashboardRange?: DashboardRangeResolvers<ContextType>;
  DashboardRecentOrder?: DashboardRecentOrderResolvers<ContextType>;
  DashboardRecentOrdersPage?: DashboardRecentOrdersPageResolvers<ContextType>;
  DashboardSalesByCategory?: DashboardSalesByCategoryResolvers<ContextType>;
  DashboardSalesTrend?: DashboardSalesTrendResolvers<ContextType>;
  DashboardSummary?: DashboardSummaryResolvers<ContextType>;
  DashboardTopProduct?: DashboardTopProductResolvers<ContextType>;
  DashboardTrendPoint?: DashboardTrendPointResolvers<ContextType>;
  DateTime?: GraphQLScalarType;
  DeleteStorePayload?: DeleteStorePayloadResolvers<ContextType>;
  DeletedProductOption?: DeletedProductOptionResolvers<ContextType>;
  DeliveryFinancialTerms?: DeliveryFinancialTermsResolvers<ContextType>;
  DeliveryMethod?: DeliveryMethodResolvers<ContextType>;
  DeliveryQuote?: DeliveryQuoteResolvers<ContextType>;
  Department?: DepartmentResolvers<ContextType>;
  DevicePairingCode?: DevicePairingCodeResolvers<ContextType>;
  DevicePairingSettings?: DevicePairingSettingsResolvers<ContextType>;
  DeviceUser?: DeviceUserResolvers<ContextType>;
  DeviceUserResponse?: DeviceUserResponseResolvers<ContextType>;
  DisableProductInventoryResult?: DisableProductInventoryResultResolvers<ContextType>;
  EconomicActivity?: EconomicActivityResolvers<ContextType>;
  EmployeeAccessChallenge?: EmployeeAccessChallengeResolvers<ContextType>;
  EmployeeAccessLock?: EmployeeAccessLockResolvers<ContextType>;
  EmployeeAccessMethods?: EmployeeAccessMethodsResolvers<ContextType>;
  EmployeeAccessPreview?: EmployeeAccessPreviewResolvers<ContextType>;
  EmployeeAccessState?: EmployeeAccessStateResolvers<ContextType>;
  EmployeeAccessUser?: EmployeeAccessUserResolvers<ContextType>;
  EmployeeActivityItem?: EmployeeActivityItemResolvers<ContextType>;
  EmployeeActivityResponse?: EmployeeActivityResponseResolvers<ContextType>;
  EmployeeCashSession?: EmployeeCashSessionResolvers<ContextType>;
  EmployeeCashSessionDetail?: EmployeeCashSessionDetailResolvers<ContextType>;
  EmployeeCashSessionEvent?: EmployeeCashSessionEventResolvers<ContextType>;
  EmployeeCashSessionTotals?: EmployeeCashSessionTotalsResolvers<ContextType>;
  EmployeeCashSessionsPage?: EmployeeCashSessionsPageResolvers<ContextType>;
  EmployeeInvitation?: EmployeeInvitationResolvers<ContextType>;
  EmployeeMember?: EmployeeMemberResolvers<ContextType>;
  EmployeeMembersResponse?: EmployeeMembersResponseResolvers<ContextType>;
  EmployeeRoleRef?: EmployeeRoleRefResolvers<ContextType>;
  EmployeeRoleUpdate?: EmployeeRoleUpdateResolvers<ContextType>;
  EmployeeSalesAnalytics?: EmployeeSalesAnalyticsResolvers<ContextType>;
  EmployeeSalesCount?: EmployeeSalesCountResolvers<ContextType>;
  EmployeeSalesDay?: EmployeeSalesDayResolvers<ContextType>;
  EmployeeSalesHour?: EmployeeSalesHourResolvers<ContextType>;
  EmployeeSalesMoneyGroup?: EmployeeSalesMoneyGroupResolvers<ContextType>;
  EmployeeSalesRefunds?: EmployeeSalesRefundsResolvers<ContextType>;
  EmployeesAffected?: EmployeesAffectedResolvers<ContextType>;
  Expense?: ExpenseResolvers<ContextType>;
  ExpenseCategoriesPayload?: ExpenseCategoriesPayloadResolvers<ContextType>;
  ExpenseCategory?: ExpenseCategoryResolvers<ContextType>;
  ExpenseCategoryTotal?: ExpenseCategoryTotalResolvers<ContextType>;
  ExpenseLine?: ExpenseLineResolvers<ContextType>;
  ExpensePage?: ExpensePageResolvers<ContextType>;
  ExpensePagePayload?: ExpensePagePayloadResolvers<ContextType>;
  ExpensePayload?: ExpensePayloadResolvers<ContextType>;
  ExpensePayment?: ExpensePaymentResolvers<ContextType>;
  ExpenseSummary?: ExpenseSummaryResolvers<ContextType>;
  ExpenseSummaryPayload?: ExpenseSummaryPayloadResolvers<ContextType>;
  ExtProductFood?: ExtProductFoodResolvers<ContextType>;
  ExtProductFoodOptional?: ExtProductFoodOptionalResolvers<ContextType>;
  ExtProductFoodSubOptional?: ExtProductFoodSubOptionalResolvers<ContextType>;
  ExtraProductImage?: ExtraProductImageResolvers<ContextType>;
  Feature?: FeatureResolvers<ContextType>;
  FilterConfig?: FilterConfigResolvers<ContextType>;
  FilterGroup?: FilterGroupResolvers<ContextType>;
  FilterTab?: FilterTabResolvers<ContextType>;
  FilterValue?: FilterValueResolvers<ContextType>;
  FinancialActivityItem?: FinancialActivityItemResolvers<ContextType>;
  FindProductByBarcodeResult?: FindProductByBarcodeResultResolvers<ContextType>;
  FloorLayoutResult?: FloorLayoutResultResolvers<ContextType>;
  FloorTable?: FloorTableResolvers<ContextType>;
  GeneralLedger?: GeneralLedgerResolvers<ContextType>;
  GeneralLedgerMovement?: GeneralLedgerMovementResolvers<ContextType>;
  GeneratedEmployeeAccess?: GeneratedEmployeeAccessResolvers<ContextType>;
  GoalData?: GoalDataResolvers<ContextType>;
  GoodsReceipt?: GoodsReceiptResolvers<ContextType>;
  GoodsReceiptLine?: GoodsReceiptLineResolvers<ContextType>;
  GoodsReceiptMovement?: GoodsReceiptMovementResolvers<ContextType>;
  GoodsReceiptMovementsPayload?: GoodsReceiptMovementsPayloadResolvers<ContextType>;
  GoodsReceiptPayload?: GoodsReceiptPayloadResolvers<ContextType>;
  GoodsReceiptsPayload?: GoodsReceiptsPayloadResolvers<ContextType>;
  GoodsReceiptsSummary?: GoodsReceiptsSummaryResolvers<ContextType>;
  GoodsReceiptsSummaryPayload?: GoodsReceiptsSummaryPayloadResolvers<ContextType>;
  GroupTable?: GroupTableResolvers<ContextType>;
  IResponseData?: IResponseDataResolvers<ContextType>;
  IResponseMultipleTag?: IResponseMultipleTagResolvers<ContextType>;
  IResponseTag?: IResponseTagResolvers<ContextType>;
  InventoryCommitment?: InventoryCommitmentResolvers<ContextType>;
  InventoryCommitmentHandler?: InventoryCommitmentHandlerResolvers<ContextType>;
  InventoryCommitmentLocation?: InventoryCommitmentLocationResolvers<ContextType>;
  InventoryCommitmentLocationDetail?: InventoryCommitmentLocationDetailResolvers<ContextType>;
  InventoryCommitmentLocator?: InventoryCommitmentLocatorResolvers<ContextType>;
  InventoryEntryContext?: InventoryEntryContextResolvers<ContextType>;
  InventoryOpeningPayload?: InventoryOpeningPayloadResolvers<ContextType>;
  InventoryValuation?: InventoryValuationResolvers<ContextType>;
  InventoryValuationsPayload?: InventoryValuationsPayloadResolvers<ContextType>;
  InvitationDelivery?: InvitationDeliveryResolvers<ContextType>;
  InvitationPreview?: InvitationPreviewResolvers<ContextType>;
  InviteEmployeeResponse?: InviteEmployeeResponseResolvers<ContextType>;
  JSON?: GraphQLScalarType;
  JournalEntry?: JournalEntryResolvers<ContextType>;
  JournalEntryLine?: JournalEntryLineResolvers<ContextType>;
  LicenseCheckout?: LicenseCheckoutResolvers<ContextType>;
  LicenseCheckoutAttempt?: LicenseCheckoutAttemptResolvers<ContextType>;
  LicensePlanPrice?: LicensePlanPriceResolvers<ContextType>;
  LicenseStatus?: LicenseStatusResolvers<ContextType>;
  MainComputer?: MainComputerResolvers<ContextType>;
  ManageStockProduct?: ManageStockProductResolvers<ContextType>;
  ManagedUnit?: ManagedUnitResolvers<ContextType>;
  ManagedUnitsPagination?: ManagedUnitsPaginationResolvers<ContextType>;
  Module?: ModuleResolvers<ContextType>;
  Money?: GraphQLScalarType;
  MoneyAlert?: MoneyAlertResolvers<ContextType>;
  Municipality?: MunicipalityResolvers<ContextType>;
  Mutation?: MutationResolvers<ContextType>;
  MyAccess?: MyAccessResolvers<ContextType>;
  MyPendingInvitation?: MyPendingInvitationResolvers<ContextType>;
  MyPendingInvitationsPage?: MyPendingInvitationsPageResolvers<ContextType>;
  MyStore?: MyStoreResolvers<ContextType>;
  OperationPolicyView?: OperationPolicyViewResolvers<ContextType>;
  OrderBoardActor?: OrderBoardActorResolvers<ContextType>;
  OrderBoardColumn?: OrderBoardColumnResolvers<ContextType>;
  OrderBoardColumnSortPayload?: OrderBoardColumnSortPayloadResolvers<ContextType>;
  OrderBoardHistoryItem?: OrderBoardHistoryItemResolvers<ContextType>;
  OrderBoardHistoryPage?: OrderBoardHistoryPageResolvers<ContextType>;
  OrderBoardHistoryPayload?: OrderBoardHistoryPayloadResolvers<ContextType>;
  OrderBoardMovePayload?: OrderBoardMovePayloadResolvers<ContextType>;
  OrderBoardMoveResult?: OrderBoardMoveResultResolvers<ContextType>;
  OrderNote?: OrderNoteResolvers<ContextType>;
  OrderNotesPayload?: OrderNotesPayloadResolvers<ContextType>;
  OrderPapu?: OrderPapuResolvers<ContextType>;
  OrderStatusResponse?: OrderStatusResponseResolvers<ContextType>;
  OrderStatusType?: OrderStatusTypeResolvers<ContextType>;
  OrderTotals?: OrderTotalsResolvers<ContextType>;
  OrderWorkflow?: OrderWorkflowResolvers<ContextType>;
  OrderWorkflowStatus?: OrderWorkflowStatusResolvers<ContextType>;
  OrderWorkflowTransition?: OrderWorkflowTransitionResolvers<ContextType>;
  Pagination?: PaginationResolvers<ContextType>;
  PairedDevice?: PairedDeviceResolvers<ContextType>;
  PairedDeviceUser?: PairedDeviceUserResolvers<ContextType>;
  PasswordSetupLinkResponse?: PasswordSetupLinkResponseResolvers<ContextType>;
  PaymentMethod?: PaymentMethodResolvers<ContextType>;
  PendingReceiptLine?: PendingReceiptLineResolvers<ContextType>;
  PendingReceiptLinesPayload?: PendingReceiptLinesPayloadResolvers<ContextType>;
  PendingSale?: PendingSaleResolvers<ContextType>;
  PendingSaleRefund?: PendingSaleRefundResolvers<ContextType>;
  PendingSaleResult?: PendingSaleResultResolvers<ContextType>;
  PermissionCatalog?: PermissionCatalogResolvers<ContextType>;
  PermissionViewDefinition?: PermissionViewDefinitionResolvers<ContextType>;
  PreviousCashFloat?: PreviousCashFloatResolvers<ContextType>;
  PrintReceiptSampleResponse?: PrintReceiptSampleResponseResolvers<ContextType>;
  PrintSaleTicketResponse?: PrintSaleTicketResponseResolvers<ContextType>;
  PrinterDevice?: PrinterDeviceResolvers<ContextType>;
  PrinterDeviceProfile?: PrinterDeviceProfileResolvers<ContextType>;
  PrinterOverview?: PrinterOverviewResolvers<ContextType>;
  PrinterProfileProvenance?: PrinterProfileProvenanceResolvers<ContextType>;
  PrinterRoleAssignment?: PrinterRoleAssignmentResolvers<ContextType>;
  PrinterTestResult?: PrinterTestResultResolvers<ContextType>;
  ProductDisableImpact?: ProductDisableImpactResolvers<ContextType>;
  ProductDisableImpactUnit?: ProductDisableImpactUnitResolvers<ContextType>;
  ProductFood?: ProductFoodResolvers<ContextType>;
  ProductFoodsResultAll?: ProductFoodsResultAllResolvers<ContextType>;
  ProductImportDocument?: ProductImportDocumentResolvers<ContextType>;
  ProductImportFile?: ProductImportFileResolvers<ContextType>;
  ProductImportIssue?: ProductImportIssueResolvers<ContextType>;
  ProductImportJob?: ProductImportJobResolvers<ContextType>;
  ProductImportJobPage?: ProductImportJobPageResolvers<ContextType>;
  ProductImportJobPayload?: ProductImportJobPayloadResolvers<ContextType>;
  ProductImportMatch?: ProductImportMatchResolvers<ContextType>;
  ProductImportNameCount?: ProductImportNameCountResolvers<ContextType>;
  ProductImportProfit?: ProductImportProfitResolvers<ContextType>;
  ProductImportProgress?: ProductImportProgressResolvers<ContextType>;
  ProductImportReport?: ProductImportReportResolvers<ContextType>;
  ProductImportRow?: ProductImportRowResolvers<ContextType>;
  ProductImportRowPage?: ProductImportRowPageResolvers<ContextType>;
  ProductImportSummary?: ProductImportSummaryResolvers<ContextType>;
  ProductImportTaxBucket?: ProductImportTaxBucketResolvers<ContextType>;
  ProductInventorySummary?: ProductInventorySummaryResolvers<ContextType>;
  ProductMovement?: ProductMovementResolvers<ContextType>;
  ProductProfitability?: ProductProfitabilityResolvers<ContextType>;
  ProductProfitabilityHistory?: ProductProfitabilityHistoryResolvers<ContextType>;
  ProductProfitabilityPeriod?: ProductProfitabilityPeriodResolvers<ContextType>;
  ProductProfitabilityReason?: ProductProfitabilityReasonResolvers<ContextType>;
  ProductProfitabilityRecommendation?: ProductProfitabilityRecommendationResolvers<ContextType>;
  ProductProfitabilityReplacement?: ProductProfitabilityReplacementResolvers<ContextType>;
  ProductProfitabilityTrendPoint?: ProductProfitabilityTrendPointResolvers<ContextType>;
  ProductProfitabilityUnit?: ProductProfitabilityUnitResolvers<ContextType>;
  ProductSalesByMonth?: ProductSalesByMonthResolvers<ContextType>;
  ProductSalesMonth?: ProductSalesMonthResolvers<ContextType>;
  ProductStockMovement?: ProductStockMovementResolvers<ContextType>;
  ProductStockMovementsMonth?: ProductStockMovementsMonthResolvers<ContextType>;
  ProductTaxChange?: ProductTaxChangeResolvers<ContextType>;
  ProductTaxChangePage?: ProductTaxChangePageResolvers<ContextType>;
  ProductTaxPreview?: ProductTaxPreviewResolvers<ContextType>;
  ProfitAndLoss?: ProfitAndLossResolvers<ContextType>;
  PurchaseOrder?: PurchaseOrderResolvers<ContextType>;
  PurchaseOrderLine?: PurchaseOrderLineResolvers<ContextType>;
  PurchaseOrderPage?: PurchaseOrderPageResolvers<ContextType>;
  PurchaseOrderPayload?: PurchaseOrderPayloadResolvers<ContextType>;
  PurchaseOrderSummary?: PurchaseOrderSummaryResolvers<ContextType>;
  PurchaseOrderSummaryPayload?: PurchaseOrderSummaryPayloadResolvers<ContextType>;
  PurchaseResult?: PurchaseResultResolvers<ContextType>;
  PurchaseReturnPayload?: PurchaseReturnPayloadResolvers<ContextType>;
  PurchaseTrendPayload?: PurchaseTrendPayloadResolvers<ContextType>;
  PurchaseTrendPoint?: PurchaseTrendPointResolvers<ContextType>;
  Query?: QueryResolvers<ContextType>;
  ReceiptPreviewLine?: ReceiptPreviewLineResolvers<ContextType>;
  ReceiptTemplateSettings?: ReceiptTemplateSettingsResolvers<ContextType>;
  ReceiptTicketPreview?: ReceiptTicketPreviewResolvers<ContextType>;
  Recipe?: RecipeResolvers<ContextType>;
  RecipeLine?: RecipeLineResolvers<ContextType>;
  RecipePayload?: RecipePayloadResolvers<ContextType>;
  ReconciliationCalculated?: ReconciliationCalculatedResolvers<ContextType>;
  ReconciliationGroup?: ReconciliationGroupResolvers<ContextType>;
  ReconciliationPaymentAudit?: ReconciliationPaymentAuditResolvers<ContextType>;
  ReconciliationRecorded?: ReconciliationRecordedResolvers<ContextType>;
  ReconciliationRow?: ReconciliationRowResolvers<ContextType>;
  ReconciliationSettlement?: ReconciliationSettlementResolvers<ContextType>;
  ReconciliationSummary?: ReconciliationSummaryResolvers<ContextType>;
  RedeemEmployeeAccessResponse?: RedeemEmployeeAccessResponseResolvers<ContextType>;
  RefundCashOption?: RefundCashOptionResolvers<ContextType>;
  RefundSettlementAudit?: RefundSettlementAuditResolvers<ContextType>;
  RefundSettlementLedger?: RefundSettlementLedgerResolvers<ContextType>;
  RefundSettlementSummary?: RefundSettlementSummaryResolvers<ContextType>;
  RegisterBannerResponse?: RegisterBannerResponseResolvers<ContextType>;
  RegisterInventoryEntryResult?: RegisterInventoryEntryResultResolvers<ContextType>;
  ReleaseAnomalousCommitmentsResult?: ReleaseAnomalousCommitmentsResultResolvers<ContextType>;
  ReleasedAnomalyOrigin?: ReleasedAnomalyOriginResolvers<ContextType>;
  ReportCatalogCategory?: ReportCatalogCategoryResolvers<ContextType>;
  ReportCatalogResponse?: ReportCatalogResponseResolvers<ContextType>;
  ReportDefinition?: ReportDefinitionResolvers<ContextType>;
  ReportDownloadResponse?: ReportDownloadResponseResolvers<ContextType>;
  ReportErrorEntry?: ReportErrorEntryResolvers<ContextType>;
  ReportFieldDefinition?: ReportFieldDefinitionResolvers<ContextType>;
  ReportFilterDefinition?: ReportFilterDefinitionResolvers<ContextType>;
  ReportFilterOption?: ReportFilterOptionResolvers<ContextType>;
  ReportJob?: ReportJobResolvers<ContextType>;
  ReportJobListResponse?: ReportJobListResponseResolvers<ContextType>;
  ReportJobResponse?: ReportJobResponseResolvers<ContextType>;
  ResolvedConfiguration?: ResolvedConfigurationResolvers<ContextType>;
  Response?: ResponseResolvers<ContextType>;
  ResponseAllOrderStatusTypes?: ResponseAllOrderStatusTypesResolvers<ContextType>;
  ResponseAllTags?: ResponseAllTagsResolvers<ContextType>;
  ResponseAvailableProduct?: ResponseAvailableProductResolvers<ContextType>;
  ResponseCategoryProduct?: ResponseCategoryProductResolvers<ContextType>;
  ResponseCategoryProductImage?: ResponseCategoryProductImageResolvers<ContextType>;
  ResponseClient?: ResponseClientResolvers<ContextType>;
  ResponseClients?: ResponseClientsResolvers<ContextType>;
  ResponseDashboardComponent?: ResponseDashboardComponentResolvers<ContextType>;
  ResponseExtProduct?: ResponseExtProductResolvers<ContextType>;
  ResponseExtProductFoodSubOptional?: ResponseExtProductFoodSubOptionalResolvers<ContextType>;
  ResponseExtraProductImage?: ResponseExtraProductImageResolvers<ContextType>;
  ResponseGoal?: ResponseGoalResolvers<ContextType>;
  ResponseManageStock?: ResponseManageStockResolvers<ContextType>;
  ResponseManagedUnitsInStock?: ResponseManagedUnitsInStockResolvers<ContextType>;
  ResponseMessageImageProduct?: ResponseMessageImageProductResolvers<ContextType>;
  ResponseOrderStatusType?: ResponseOrderStatusTypeResolvers<ContextType>;
  ResponseProduct?: ResponseProductResolvers<ContextType>;
  ResponseRoles?: ResponseRolesResolvers<ContextType>;
  ResponseSalesStore?: ResponseSalesStoreResolvers<ContextType>;
  ResponseScheduleStore?: ResponseScheduleStoreResolvers<ContextType>;
  ResponseShoppingCart?: ResponseShoppingCartResolvers<ContextType>;
  ResponseUploadLogo?: ResponseUploadLogoResolvers<ContextType>;
  RewardsAchievement?: RewardsAchievementResolvers<ContextType>;
  RewardsBudget?: RewardsBudgetResolvers<ContextType>;
  RewardsCampaign?: RewardsCampaignResolvers<ContextType>;
  RewardsCampaignGrant?: RewardsCampaignGrantResolvers<ContextType>;
  RewardsCampaignOperations?: RewardsCampaignOperationsResolvers<ContextType>;
  RewardsCatalogItem?: RewardsCatalogItemResolvers<ContextType>;
  RewardsChallenge?: RewardsChallengeResolvers<ContextType>;
  RewardsChallengeProgress?: RewardsChallengeProgressResolvers<ContextType>;
  RewardsChallengeVersion?: RewardsChallengeVersionResolvers<ContextType>;
  RewardsCoinEntry?: RewardsCoinEntryResolvers<ContextType>;
  RewardsCoinGrant?: RewardsCoinGrantResolvers<ContextType>;
  RewardsDelivery?: RewardsDeliveryResolvers<ContextType>;
  RewardsFeature?: RewardsFeatureResolvers<ContextType>;
  RewardsFeatureAccessState?: RewardsFeatureAccessStateResolvers<ContextType>;
  RewardsLevel?: RewardsLevelResolvers<ContextType>;
  RewardsLevelTransition?: RewardsLevelTransitionResolvers<ContextType>;
  RewardsMerchantLevel?: RewardsMerchantLevelResolvers<ContextType>;
  RewardsMetricOption?: RewardsMetricOptionResolvers<ContextType>;
  RewardsNotification?: RewardsNotificationResolvers<ContextType>;
  RewardsProfile?: RewardsProfileResolvers<ContextType>;
  RewardsProgramDraft?: RewardsProgramDraftResolvers<ContextType>;
  RewardsProgramLevel?: RewardsProgramLevelResolvers<ContextType>;
  RewardsProgramPreview?: RewardsProgramPreviewResolvers<ContextType>;
  RewardsRedemption?: RewardsRedemptionResolvers<ContextType>;
  RewardsRuleSimulation?: RewardsRuleSimulationResolvers<ContextType>;
  RewardsSyncCredential?: RewardsSyncCredentialResolvers<ContextType>;
  RewardsSyncInstallation?: RewardsSyncInstallationResolvers<ContextType>;
  RewardsSyncState?: RewardsSyncStateResolvers<ContextType>;
  RewardsWalletAccess?: RewardsWalletAccessResolvers<ContextType>;
  RewardsXpEntry?: RewardsXpEntryResolvers<ContextType>;
  Road?: RoadResolvers<ContextType>;
  Roles?: RolesResolvers<ContextType>;
  SaleAttendant?: SaleAttendantResolvers<ContextType>;
  SaleCalculatedExact?: SaleCalculatedExactResolvers<ContextType>;
  SaleCalculatedExtra?: SaleCalculatedExtraResolvers<ContextType>;
  SaleCalculatedLine?: SaleCalculatedLineResolvers<ContextType>;
  SaleCalculatedTotals?: SaleCalculatedTotalsResolvers<ContextType>;
  SaleCancellationBlocker?: SaleCancellationBlockerResolvers<ContextType>;
  SaleCancellationCharges?: SaleCancellationChargesResolvers<ContextType>;
  SaleCancellationFollowUp?: SaleCancellationFollowUpResolvers<ContextType>;
  SaleCancellationRecoveryResult?: SaleCancellationRecoveryResultResolvers<ContextType>;
  SaleCancellationView?: SaleCancellationViewResolvers<ContextType>;
  SaleCashRounding?: SaleCashRoundingResolvers<ContextType>;
  SaleDelivery?: SaleDeliveryResolvers<ContextType>;
  SaleFinancialExact?: SaleFinancialExactResolvers<ContextType>;
  SaleFinancialSettlement?: SaleFinancialSettlementResolvers<ContextType>;
  SaleFinancials?: SaleFinancialsResolvers<ContextType>;
  SaleLineTax?: SaleLineTaxResolvers<ContextType>;
  SalePaymentEvidence?: SalePaymentEvidenceResolvers<ContextType>;
  SalePersistedAmounts?: SalePersistedAmountsResolvers<ContextType>;
  SaleRefundAccounting?: SaleRefundAccountingResolvers<ContextType>;
  SaleRefundAccountingLine?: SaleRefundAccountingLineResolvers<ContextType>;
  SaleRefundCashQuote?: SaleRefundCashQuoteResolvers<ContextType>;
  SaleRefundItemView?: SaleRefundItemViewResolvers<ContextType>;
  SaleRefundKardexAmount?: SaleRefundKardexAmountResolvers<ContextType>;
  SaleRefundKardexAudit?: SaleRefundKardexAuditResolvers<ContextType>;
  SaleRefundPreview?: SaleRefundPreviewResolvers<ContextType>;
  SaleRefundPreviewLine?: SaleRefundPreviewLineResolvers<ContextType>;
  SaleRefundQuote?: SaleRefundQuoteResolvers<ContextType>;
  SaleRefundStockExtra?: SaleRefundStockExtraResolvers<ContextType>;
  SaleRefundTaxPortion?: SaleRefundTaxPortionResolvers<ContextType>;
  SaleRefundView?: SaleRefundViewResolvers<ContextType>;
  SaleSettlement?: SaleSettlementResolvers<ContextType>;
  SaleSummaryRow?: SaleSummaryRowResolvers<ContextType>;
  SaleTable?: SaleTableResolvers<ContextType>;
  SaleTaxExact?: SaleTaxExactResolvers<ContextType>;
  SaleTaxLine?: SaleTaxLineResolvers<ContextType>;
  SaleTaxTotals?: SaleTaxTotalsResolvers<ContextType>;
  SalesAmountTodayResponse?: SalesAmountTodayResponseResolvers<ContextType>;
  SalesBoard?: SalesBoardResolvers<ContextType>;
  SalesBoardCount?: SalesBoardCountResolvers<ContextType>;
  SalesBoardPage?: SalesBoardPageResolvers<ContextType>;
  SalesIndicators?: SalesIndicatorsResolvers<ContextType>;
  SalesReconciliationReport?: SalesReconciliationReportResolvers<ContextType>;
  SaveOrderWorkflowPayload?: SaveOrderWorkflowPayloadResolvers<ContextType>;
  SendSaleReceiptWhatsappResult?: SendSaleReceiptWhatsappResultResolvers<ContextType>;
  ShoppingCart?: ShoppingCartResolvers<ContextType>;
  StockMovementSummary?: StockMovementSummaryResolvers<ContextType>;
  StockReconciliationRow?: StockReconciliationRowResolvers<ContextType>;
  StockUpdatedByIdPayload?: StockUpdatedByIdPayloadResolvers<ContextType>;
  Store?: StoreResolvers<ContextType>;
  StoreLegalProfileUpdateResponse?: StoreLegalProfileUpdateResponseResolvers<ContextType>;
  StoreLegalProfileView?: StoreLegalProfileViewResolvers<ContextType>;
  StoreOrders?: StoreOrdersResolvers<ContextType>;
  StoreSchedule?: StoreScheduleResolvers<ContextType>;
  StoreSetupDismissResponse?: StoreSetupDismissResponseResolvers<ContextType>;
  StoreSetupStatus?: StoreSetupStatusResolvers<ContextType>;
  StoreSetupStep?: StoreSetupStepResolvers<ContextType>;
  StoreTable?: StoreTableResolvers<ContextType>;
  StoreTablesResponse?: StoreTablesResponseResolvers<ContextType>;
  StoreTaxProfile?: StoreTaxProfileResolvers<ContextType>;
  StoreTaxProfileVersion?: StoreTaxProfileVersionResolvers<ContextType>;
  SubModule?: SubModuleResolvers<ContextType>;
  Subscription?: SubscriptionResolvers<ContextType>;
  SupplierCreditNote?: SupplierCreditNoteResolvers<ContextType>;
  SupplierCreditNoteLine?: SupplierCreditNoteLineResolvers<ContextType>;
  SupplierCreditNotePayload?: SupplierCreditNotePayloadResolvers<ContextType>;
  SupplierCreditNotesPayload?: SupplierCreditNotesPayloadResolvers<ContextType>;
  SupplierInvoice?: SupplierInvoiceResolvers<ContextType>;
  SupplierInvoiceLine?: SupplierInvoiceLineResolvers<ContextType>;
  SupplierInvoicePayload?: SupplierInvoicePayloadResolvers<ContextType>;
  SupplierInvoiceSummary?: SupplierInvoiceSummaryResolvers<ContextType>;
  SupplierInvoiceSummaryPayload?: SupplierInvoiceSummaryPayloadResolvers<ContextType>;
  SupplierInvoiceTaxPreview?: SupplierInvoiceTaxPreviewResolvers<ContextType>;
  SupplierInvoiceTaxPreviewLine?: SupplierInvoiceTaxPreviewLineResolvers<ContextType>;
  SupplierInvoiceTaxPreviewPayload?: SupplierInvoiceTaxPreviewPayloadResolvers<ContextType>;
  SupplierInvoicesPayload?: SupplierInvoicesPayloadResolvers<ContextType>;
  SupplierPayable?: SupplierPayableResolvers<ContextType>;
  SupplierPayablesPayload?: SupplierPayablesPayloadResolvers<ContextType>;
  SupplierPayablesSummary?: SupplierPayablesSummaryResolvers<ContextType>;
  SupplierPayment?: SupplierPaymentResolvers<ContextType>;
  SupplierPaymentApplication?: SupplierPaymentApplicationResolvers<ContextType>;
  SupplierPaymentPayload?: SupplierPaymentPayloadResolvers<ContextType>;
  SupplierPaymentsPayload?: SupplierPaymentsPayloadResolvers<ContextType>;
  SupplierProduct?: SupplierProductResolvers<ContextType>;
  SupplierProductCandidate?: SupplierProductCandidateResolvers<ContextType>;
  SupplierProductCandidatePage?: SupplierProductCandidatePageResolvers<ContextType>;
  SupplierProductCount?: SupplierProductCountResolvers<ContextType>;
  SupplierProductCountList?: SupplierProductCountListResolvers<ContextType>;
  SupplierProductList?: SupplierProductListResolvers<ContextType>;
  SupplierProductPayload?: SupplierProductPayloadResolvers<ContextType>;
  TableAssignee?: TableAssigneeResolvers<ContextType>;
  TableResponse?: TableResponseResolvers<ContextType>;
  TableSession?: TableSessionResolvers<ContextType>;
  TableSessionExtra?: TableSessionExtraResolvers<ContextType>;
  TableSessionItem?: TableSessionItemResolvers<ContextType>;
  TableSessionResult?: TableSessionResultResolvers<ContextType>;
  TagsProduct?: TagsProductResolvers<ContextType>;
  TaxActivityRow?: TaxActivityRowResolvers<ContextType>;
  TaxCategory?: TaxCategoryResolvers<ContextType>;
  TaxCodeCount?: TaxCodeCountResolvers<ContextType>;
  TaxFamilyTotal?: TaxFamilyTotalResolvers<ContextType>;
  TaxProfileImpact?: TaxProfileImpactResolvers<ContextType>;
  TaxReconciliation?: TaxReconciliationResolvers<ContextType>;
  TaxReconciliationLine?: TaxReconciliationLineResolvers<ContextType>;
  TaxReport?: TaxReportResolvers<ContextType>;
  TaxReportRow?: TaxReportRowResolvers<ContextType>;
  TaxReportTotals?: TaxReportTotalsResolvers<ContextType>;
  TaxUnclassifiedSummary?: TaxUnclassifiedSummaryResolvers<ContextType>;
  ThirdParty?: ThirdPartyResolvers<ContextType>;
  ThirdPartyPage?: ThirdPartyPageResolvers<ContextType>;
  ThirdPartyPayload?: ThirdPartyPayloadResolvers<ContextType>;
  ThirdPartyProfilesPayload?: ThirdPartyProfilesPayloadResolvers<ContextType>;
  ThirdPartyTaxProfile?: ThirdPartyTaxProfileResolvers<ContextType>;
  TotalSalesResult?: TotalSalesResultResolvers<ContextType>;
  TransferStoreOwnershipNewOwner?: TransferStoreOwnershipNewOwnerResolvers<ContextType>;
  TransferStoreOwnershipResult?: TransferStoreOwnershipResultResolvers<ContextType>;
  TrialBalance?: TrialBalanceResolvers<ContextType>;
  TrialBalanceRow?: TrialBalanceRowResolvers<ContextType>;
  TypeFeature?: TypeFeatureResolvers<ContextType>;
  UnclassifiedProductsPage?: UnclassifiedProductsPageResolvers<ContextType>;
  UnprofitableProduct?: UnprofitableProductResolvers<ContextType>;
  UnprofitableProducts?: UnprofitableProductsResolvers<ContextType>;
  UpdateModuleOrderPayload?: UpdateModuleOrderPayloadResolvers<ContextType>;
  UpdateRoleResponse?: UpdateRoleResponseResolvers<ContextType>;
  Upload?: GraphQLScalarType;
  User?: UserResolvers<ContextType>;
  WeeklyStockChange?: WeeklyStockChangeResolvers<ContextType>;
  WhatsappCampaignResult?: WhatsappCampaignResultResolvers<ContextType>;
  WhatsappContact?: WhatsappContactResolvers<ContextType>;
  WhatsappContactImportResult?: WhatsappContactImportResultResolvers<ContextType>;
  WhatsappContactsResult?: WhatsappContactsResultResolvers<ContextType>;
  WhatsappRecipient?: WhatsappRecipientResolvers<ContextType>;
  WhatsappRecipientsResult?: WhatsappRecipientsResultResolvers<ContextType>;
  WhatsappSendResult?: WhatsappSendResultResolvers<ContextType>;
  WhatsappSender?: WhatsappSenderResolvers<ContextType>;
  catProducts?: CatProductsResolvers<ContextType>;
  catProductsWithProduct?: CatProductsWithProductResolvers<ContextType>;
  contextError?: ContextErrorResolvers<ContextType>;
  customTotalAndCatProductsWithProduct?: CustomTotalAndCatProductsWithProductResolvers<ContextType>;
  errors?: ErrorsResolvers<ContextType>;
};

