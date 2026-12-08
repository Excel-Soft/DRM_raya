<?php
/**
 * Daily cron: send domain / hosting / SSL renewal reminders at 90, 60, 45, 25, 7, and 1 day(s) before expiry.
 * Example crontab (9:00 AM PKT):
 * 0 9 * * * /usr/bin/php /home/webexcelspk/public_html/drm/cron_scripts/domain_renewal_reminder_cron.php >> /home/webexcelspk/public_html/drm/cron_scripts/domain_renewal_reminder.log 2>&1
 */

ini_set('display_errors', 0);
ini_set('log_errors', 1);
ini_set('error_log', __DIR__ . '/domain_renewal_reminder.log');

if (!isset($_SERVER['REQUEST_METHOD'])) {
    $_SERVER['REQUEST_METHOD'] = 'CLI';
}

require_once __DIR__ . '/../layouts/func.php';
require_once __DIR__ . '/../layouts/emails/domain_renewal_reminder.php';

error_log('Domain renewal reminder cron started at ' . date('Y-m-d H:i:s'));

$summary = drm_run_domain_renewal_reminder_cron();

error_log('Domain renewal reminder cron finished: ' . json_encode($summary));

echo date('Y-m-d H:i:s') . ' ' . json_encode($summary) . PHP_EOL;
