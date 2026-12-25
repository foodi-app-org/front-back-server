jest.mock('../infrastructure/repositories/sequelize-order-notifications.repository', () => ({ SequelizeOrderNotificationsRepository: jest.fn() }))
jest.mock('../infrastructure/sale-state', () => ({ isFullyRefunded: jest.fn() }))
jest.mock('../infrastructure/whatsapp-channel', () => ({ whatsappChannel: jest.fn() }))
const service = jest.fn()

jest.mock('../application/order-notifications.service', () => ({ OrderNotificationsService: service }))

it('el cupo manual respeta WHATSAPP_MANUAL_SEND_PER_HOUR y es por comercio', () => {
  const before = process.env.WHATSAPP_MANUAL_SEND_PER_HOUR

  process.env.WHATSAPP_MANUAL_SEND_PER_HOUR = '1'
  try {
    const { OrderNotificationsFactory } = require('../main/factories/order-notifications.factory')

    OrderNotificationsFactory('a'); OrderNotificationsFactory('a'); OrderNotificationsFactory('b')
    const [first, second, other] = service.mock.calls.map(([deps]) => deps.allowManual())

    expect([typeof first, second, typeof other]).toEqual(['function', null, 'function'])
  } finally {
    if (before === undefined) delete process.env.WHATSAPP_MANUAL_SEND_PER_HOUR
    else process.env.WHATSAPP_MANUAL_SEND_PER_HOUR = before
  }
})
