"""Seed active employees in a local SQLite store. Dry-run unless --apply is passed."""

import argparse
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from uuid import UUID, uuid5


def seed(db, store_id, store_name, count, apply):
    store = db.execute(
        'SELECT storeName FROM "public.stores" WHERE idStore = ?', (store_id,)
    ).fetchone()
    if store != (store_name,):
        raise ValueError('El nombre del comercio no coincide con el identificador indicado.')

    tenant = f'tenant_{store_id}'
    role = db.execute(
        f'SELECT idRole FROM "{tenant}.roles" WHERE name = ? AND state = 1',
        ('CAJERO',),
    ).fetchone()
    if role is None:
        raise ValueError('El comercio necesita un rol CAJERO activo.')

    now = datetime.now(timezone.utc).isoformat(sep=' ', timespec='milliseconds')
    namespace = UUID(store_id)
    created = 0
    for number in range(1, count + 1):
        marker = f'test-employee-{number:04d}'
        user_id = str(uuid5(namespace, f'{marker}:user'))
        employee_id = str(uuid5(namespace, f'{marker}:employee'))
        membership_id = str(uuid5(namespace, f'{marker}:membership'))
        email = f'{marker}.{store_id}@example.invalid'
        name = f'Empleado de prueba {number:04d}'

        existing = db.execute(
            f'SELECT idUser, eEmail FROM "{tenant}.employees" WHERE eId = ?',
            (employee_id,),
        ).fetchone()
        if existing is not None:
            if existing != (user_id, email):
                raise ValueError(f'El identificador de {name} está ocupado.')
            continue

        if db.execute(
            'SELECT 1 FROM "public.users" WHERE id = ? OR email = ?', (user_id, email)
        ).fetchone() or db.execute(
            f'SELECT 1 FROM "{tenant}.employees" WHERE idStore = ? AND eEmail = ?', (store_id, email)
        ).fetchone():
            raise ValueError(f'Ya existe una cuenta o fila con el identificador de {name}.')

        created += 1
        if not apply:
            continue

        db.execute(
            '''INSERT INTO "public.users" (id, name, email, uState, createdAt, updatedAt)
               VALUES (?, ?, ?, 1, ?, ?)''',
            (user_id, name, email, now, now),
        )
        db.execute(
            f'''INSERT INTO "{tenant}.employees"
                (eId, idStore, idUser, idRole, name, eEmail, eState, status, acceptedAt, createdAt, updatedAt)
                VALUES (?, ?, ?, ?, ?, ?, 1, 'ACTIVE', ?, ?, ?)''',
            (employee_id, store_id, user_id, role[0], name, email, now, now, now),
        )
        db.execute(
            '''INSERT INTO "public.store_memberships" (id, userId, idStore, eId, status, createdAt, updatedAt)
               VALUES (?, ?, ?, ?, 'ACTIVE', ?, ?)''',
            (membership_id, user_id, store_id, employee_id, now, now),
        )

    return created


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--db', type=Path, required=True)
    parser.add_argument('--store', type=UUID, required=True)
    parser.add_argument('--expected-name', required=True)
    parser.add_argument('--count', type=int, default=200)
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()

    if not 1 <= args.count <= 1000:
        parser.error('--count debe estar entre 1 y 1000')

    mode = 'rw' if args.apply else 'ro'
    with sqlite3.connect(f'{args.db.resolve().as_uri()}?mode={mode}', uri=True, timeout=15) as db:
        if args.apply:
            db.execute('BEGIN IMMEDIATE')
        count = seed(db, str(args.store), args.expected_name, args.count, args.apply)

    action = 'insertados' if args.apply else 'por insertar'
    print(f'{args.expected_name}: {count} empleados de prueba {action}; {args.count - count} ya existían.')


if __name__ == '__main__':
    main()
