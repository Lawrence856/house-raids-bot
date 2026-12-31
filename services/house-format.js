export function displayHouseFormat(value) {
    return /^\d+$/.test(value) ? `${value}x${value}` : value;
}
