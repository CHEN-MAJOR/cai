-- Existing accounts were created before email verification existed.
UPDATE `User` SET `emailVerified` = true, `emailVerifiedAt` = COALESCE(`emailVerifiedAt`, NOW(3))
WHERE `email` IS NOT NULL AND `emailVerified` = false;
