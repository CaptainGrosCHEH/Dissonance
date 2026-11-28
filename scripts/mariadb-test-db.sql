-- separate database for the automated tests (emptied by every test run)
CREATE DATABASE IF NOT EXISTS xmppchat_test CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;
GRANT ALL PRIVILEGES ON xmppchat_test.* TO 'xmpp'@'%';
FLUSH PRIVILEGES;
