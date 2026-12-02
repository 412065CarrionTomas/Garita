const money = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS' });
/** "$ 170.000,00" a partir del monto que manda la API como texto. */
export const formatMoney = (amount: string) => money.format(Number(amount));
