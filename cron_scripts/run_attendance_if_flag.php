<?php
chdir(__DIR__);

$flag = __DIR__ . '/run_attendance.flag';
$runnerLog = __DIR__ . '/runner.log';
$procLog = __DIR__ . '/attendance_cron.log';

file_put_contents($runnerLog, "[".date('Y-m-d H:i:s')."] runner tick\n", FILE_APPEND);

if (!file_exists($flag)) {
    exit;
}

// consume flag so it runs once
unlink($flag);

file_put_contents($runnerLog, "[".date('Y-m-d H:i:s')."] flag found -> running attendance_processor.php\n", FILE_APPEND);

// run processor
$cmd = "/bin/php " . escapeshellarg(__DIR__ . "/attendance_processor.php") . " >> " . escapeshellarg($procLog) . " 2>&1";
exec($cmd, $out, $code);

file_put_contents($runnerLog, "[".date('Y-m-d H:i:s')."] processor exit_code=$code\n", FILE_APPEND);
