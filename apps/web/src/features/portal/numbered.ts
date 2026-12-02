/** El portal no recibe ids de rondas ni emergencias: dos filas iguales solo se distinguen por su lugar. */
export const numbered = <T>(rows: T[]) => rows.map((row, index) => ({ ...row, id: String(index) }));
