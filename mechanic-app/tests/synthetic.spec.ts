import { test, expect } from '@playwright/test'

async function clean(page:import('@playwright/test').Page){await page.goto('/');await page.evaluate(()=>localStorage.clear());await page.reload()}
async function diagnose(page:import('@playwright/test').Page){await page.getByRole('button',{name:'Получить результат диагностики'}).click();await expect(page.getByRole('button',{name:'Получить результат диагностики'})).toBeEnabled()}

test('С1: отклонение из Mock ML и доказательная панель',async({page})=>{
 const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message))
 await clean(page)
 await diagnose(page)
 await expect(page.locator('.messages').getByText('Предполагаемое отклонение: Низкое давление масла',{exact:false})).toBeVisible()
 await expect(page.locator('.messages').getByText('anomaly_score',{exact:false})).toBeVisible()
 await expect(page.locator('.source-document')).toBeVisible()
 await expect(page.locator('.trace')).toContainText('ML tool')
 expect(errors).toEqual([])
})

test('С2: вопрос по руководству показывает PDF-страницы и графовое расширение',async({page})=>{
 await clean(page)
 await page.getByPlaceholder('Спросите: какой момент затяжки крышек коренных подшипников?').fill('Какой момент затяжки крышек коренных подшипников?')
 await page.getByRole('button',{name:'Отправить',exact:true}).click()
 await expect(page.locator('.source-document')).toBeVisible()
 await expect(page.locator('.source-tabs button')).not.toHaveCount(0)
 await expect(page.locator('.source-tabs')).toContainText('PDF')
})

test('С3: плохая запись не даёт заключения и заявки',async({page})=>{
 await clean(page)
 await page.getByLabel('Госномер').selectOption('P456AT178')
 await page.getByLabel('Сессия').selectOption('S-0003')
 await diagnose(page)
 await expect(page.locator('.messages').getByText('Запись непригодна для анализа. Заключение о состоянии двигателя не формируется. Повторите запись.',{exact:true})).toBeVisible()
 await expect(page.getByRole('button',{name:'Подготовить заявку'})).toHaveCount(0)
})

test('Норма: продолжение контроля без дефекта из общих знаний',async({page})=>{
 await clean(page)
 await page.getByLabel('Госномер').selectOption('P456AT178')
 await page.getByLabel('Сессия').selectOption('S-0001')
 await diagnose(page)
 await expect(page.locator('.messages').getByText('Значимых отклонений в этой проверке не обнаружено. Продолжайте плановый контроль.',{exact:true})).toBeVisible()
 await expect(page.getByRole('button',{name:'Подготовить заявку'})).toHaveCount(0)
})

test('Мобильный сценарий не создаёт горизонтальный скролл',async({page})=>{
 await page.setViewportSize({width:375,height:812});await clean(page)
 expect(await page.evaluate(()=>document.documentElement.scrollWidth>document.documentElement.clientWidth)).toBe(false)
 await page.getByRole('button',{name:'Меню'}).click()
 await expect(page.getByRole('button',{name:'Главный механик'})).toBeVisible()
})


test('Полный путь: полная процедура → подтверждение → ticket_id → журнал',async({page})=>{
 const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message))
 await clean(page)
 await page.getByLabel('Госномер').selectOption('M333YK47')
 await page.getByLabel('Сессия').selectOption('S-0005')
 await diagnose(page)
 await expect(page.locator('.messages')).toContainText('Предполагаемое отклонение: Дизельная топливоподача')
 await page.getByRole('button',{name:'Подготовить заявку'}).click()
 await expect(page.getByRole('dialog')).toBeVisible()
 await expect(page.getByRole('dialog')).toContainText('M333YK47')
 await expect(page.getByRole('dialog')).toContainText('S-0005')
 await page.getByRole('button',{name:'Подтвердить и создать заявку'}).click()
 await expect(page.locator('.messages')).toContainText(/Заявка TKT-\d{4} создана в Mock ТОиР/)
 await expect(page.locator('.tickets-mini')).toContainText(/TKT-\d{4}/)
 await expect(page.locator('#session-journal')).toContainText(/Заявка TKT-\d{4}/)
 expect(errors).toEqual([])
})


test('С4: главный механик видит парк и открывает приоритетное ТС',async({page})=>{
 await clean(page)
 await page.getByRole('button',{name:'Главный механик'}).click()
 await expect(page.getByRole('heading',{name:'Состояние автопарка'})).toBeVisible()
 await expect(page.locator('.fleet-total')).toContainText('50')
 await page.locator('.fleet-row').first().click()
 await expect(page.locator('.history-card')).toBeVisible()
 await expect(page.locator('.history-card')).toContainText('Динамика проверок')
})

test('Вне базы: нет выдуманного ответа и источника',async({page})=>{
 await clean(page)
 await page.getByPlaceholder('Спросите: какой момент затяжки крышек коренных подшипников?').fill('Какой цвет кабины разрешён при ремонте?')
 await page.getByRole('button',{name:'Отправить',exact:true}).click()
 await expect(page.locator('.messages')).toContainText('Оснований недостаточно')
 await expect(page.locator('.clarification-banner')).toContainText('CRAG')
 await expect(page.locator('.source-document')).toHaveCount(0)
})

test('Несовместимость: бензиновый ЗМЗ и дизельная топливоподача не становятся диагнозом',async({page})=>{
 await clean(page)
 await page.getByLabel('Госномер').selectOption('Y652CK98')
 await page.getByLabel('Сессия').selectOption('S-0132')
 await diagnose(page)
 await expect(page.locator('.messages')).toContainText(/не соответствует|несовместим|ошибк/i)
 await expect(page.getByRole('button',{name:'Подготовить заявку'})).toHaveCount(0)
})

test('Низкая уверенность: confidence ниже 0,50 блокирует заявку',async({page})=>{
 await clean(page)
 await page.getByLabel('Госномер').selectOption('M739BA198')
 await page.getByLabel('Сессия').selectOption('S-0103')
 await diagnose(page)
 await expect(page.locator('.messages')).toContainText(/0,50|низк|уверенн/i)
 await expect(page.getByRole('button',{name:'Подготовить заявку'})).toHaveCount(0)
})

test('Warning: помехи явно показаны механику',async({page})=>{
 await clean(page)
 await page.getByLabel('Госномер').selectOption('O263CH47')
 await page.getByLabel('Сессия').selectOption('S-0028')
 await diagnose(page)
 await expect(page.locator('.recording-warning')).toContainText('На записи есть помехи')
})

test('Ошибка ТОиР не выдаётся за созданную заявку',async({page})=>{
 await clean(page)
 await page.getByLabel('Госномер').selectOption('M333YK47')
 await page.getByLabel('Сессия').selectOption('S-0005')
 await diagnose(page)
 await page.getByRole('button',{name:'Подготовить заявку'}).click()
 await page.route('**/tickets',route=>route.abort('failed'))
 await page.getByRole('button',{name:'Подтвердить и создать заявку'}).click()
 await expect(page.locator('.messages')).toContainText('Отправка заявки не подтверждена')
 await expect(page.locator('.messages')).not.toContainText(/Заявка TKT-\d{4} создана/)
})


test('Главный механик: карантин фильтрует ТС и открывает месячную динамику',async({page})=>{
 await clean(page)
 await page.getByRole('button',{name:'Главный механик'}).click()
 const quarantine=page.locator('.fleet-stats .failed')
 const expected=Number(await quarantine.locator('strong').textContent())
 await quarantine.click()
 await expect(page.locator('.fleet-row')).toHaveCount(expected)
 expect(expected).toBeGreaterThan(0)
 await page.locator('.fleet-row').first().click()
 await expect(page.locator('.history-card')).toContainText('последний месяц')
 await expect(page.getByRole('img',{name:'График anomaly score'})).toBeVisible()
})


test('CRAG: уточнение повторяет исходный поиск и даёт источник',async({page})=>{
 await clean(page)
 const input=page.getByPlaceholder('Спросите: какой момент затяжки крышек коренных подшипников?')
 await input.fill('Как проверить неизвестный узел?')
 await page.getByRole('button',{name:'Отправить',exact:true}).click()
 await expect(page.locator('.clarification-banner')).toBeVisible()
 await input.fill('Проверка давления масла')
 await page.getByRole('button',{name:'Отправить',exact:true}).click()
 await expect(page.locator('.clarification-banner')).toHaveCount(0)
 await expect(page.locator('.source-document')).toBeVisible()
 await expect(page.locator('.source-tabs')).toContainText('PDF')
})
