// SICAR's «GRANEL (S/N)» only means that fractions may be sold. In the stores' real exports most of
// the products marked S are sold by piece (soft drinks, cigarettes, cans), so the mark is checked
// against the description and the barcode. Without clear evidence SICAR's mark is kept.
const plain = (value: string) =>
  value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

// A barcode printed by a manufacturer. Codes starting with 2 or 99 are internal ones: scales use
// the first and SICAR generates the second for products without a barcode.
export function isBarcode(code: string) {
  if (!/^(\d{8}|\d{12,14})$/.test(code)) return false;
  const digits = code.padStart(14, '0');
  if (/^0*$/.test(digits)) return false;
  if (code.length !== 8 && /^0(2|99)/.test(digits)) return false;
  const sum = [...digits.slice(0, 13)].reduce((s, d, i) => s + Number(d) * (i % 2 ? 1 : 3), 0);
  return (10 - (sum % 10)) % 10 === Number(digits[13]);
}

// «Tomate kg» is sold by weight; in «Jabón 1 kg» the kilos are the size of the package.
const WEIGHT = /(?:^|[^\d\s./,])[\s./,]*\b(?:kgs?|kilos?|granel)\b/,
  LONE_K = /[^\d\s]\s+k$/,
  SIZE = /\d\s*(?:ml|l|lt|lts|litros?|g|gr|grs|gms?|oz|pz|pzas?|piezas?)\b/,
  KILO_SIZE = /\d\s*(?:kgs?|kilos?)\b/,
  PIECE = /\b(?:pz|pza|pzas|pieza|piezas)\b|^(?:cigarros?|pan dulce|pay|payde)\b/,
  // Whole bars and trays carry a barcode but are cut and weighed, unless the name has a size.
  DELI = /^(?:queso|jamon|salchicha|winie|tocino|chuleta|mortadela)\b/;

export type SicarUnit = { bulk: boolean; doubtful: boolean };
export function sicarUnit(marked: boolean, description: string, codes: string[]): SicarUnit {
  const name = plain(description).trim(),
    barcode = codes.some(isBarcode),
    weight = WEIGHT.test(name);
  if (!marked) return { bulk: weight && !barcode, doubtful: false };
  if (weight || (!barcode && LONE_K.test(name))) return { bulk: true, doubtful: false };
  if (PIECE.test(name) || SIZE.test(name)) return { bulk: false, doubtful: false };
  if (barcode && (KILO_SIZE.test(name) || !DELI.test(name)))
    return { bulk: false, doubtful: false };
  return { bulk: true, doubtful: !DELI.test(name) };
}
