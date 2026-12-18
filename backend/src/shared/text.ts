/** "1 subject", "3 subjects"; pass `many` for irregular words ("1 class", "2 classes"). */
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
