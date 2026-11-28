let permitted = () => false;

export function setProtectedAdmission(check: () => boolean): void {
    permitted = check;
}

export function protectedAction(action: () => void): void {
    if (permitted()) action();
}
