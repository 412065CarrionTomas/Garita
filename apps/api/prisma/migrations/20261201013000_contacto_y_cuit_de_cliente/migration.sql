ALTER TABLE "Client"
  ADD COLUMN "firstName" TEXT,
  ADD COLUMN "lastName" TEXT,
  ADD COLUMN "position" TEXT;

-- Primera palabra como nombre y el resto como apellido; se corrige desde Editar cliente.
UPDATE "Client" SET
  "firstName" = left(split_part(trim("contactName"), ' ', 1), 60),
  "lastName" = left(trim(substr(trim("contactName"), length(split_part(trim("contactName"), ' ', 1)) + 1)), 60);

-- Un solo correo: si el cliente ya tiene acceso al portal, manda el del inicio de sesión.
-- Con varios accesos: el que coincide con el contacto, después los habilitados y el más antiguo.
UPDATE "Client" c SET
  "firstName" = u."firstName",
  "lastName" = u."lastName",
  "position" = u."position",
  "email" = u."email"
FROM (
  SELECT DISTINCT ON (p."clientId") p.*
  FROM "User" p
  JOIN "Client" pc ON pc."id" = p."clientId"
  WHERE p."role" = 'client'
  ORDER BY p."clientId", (p."email" = pc."email") DESC, (p."status" <> 'deactivated') DESC, p."createdAt"
) u
WHERE u."clientId" = c."id";

ALTER TABLE "Client"
  ALTER COLUMN "firstName" SET NOT NULL,
  ALTER COLUMN "lastName" SET NOT NULL,
  DROP COLUMN "contactName";

-- CUIT solo con dígitos. Si hay repetidos, el índice falla y la migración no se aplica.
UPDATE "Client" SET "taxId" = NULLIF(regexp_replace("taxId", '[\s.-]', '', 'g'), '');
CREATE UNIQUE INDEX "Client_companyId_taxId_key" ON "Client"("companyId", "taxId");
