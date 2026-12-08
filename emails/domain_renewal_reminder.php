<?php

use PHPMailer\PHPMailer\PHPMailer;
use PHPMailer\PHPMailer\Exception;

require __DIR__ . '/../../assets/PHPMailer/PHPMailer/src/Exception.php';
require __DIR__ . '/../../assets/PHPMailer/PHPMailer/src/PHPMailer.php';
require __DIR__ . '/../../assets/PHPMailer/PHPMailer/src/SMTP.php';

/**
 * @param array<int, array> $products Rows from domainRenewalProductsDueInDays
 * @param array{skip_log?: bool, test?: bool, skip_attachment?: bool} $options
 */
function drm_send_domain_renewal_reminder_email($com_id, array $products, $days_before, array $options = [])
{
    global $con, $drm_domain_renewal_last_error;

    $com_id = (int) $com_id;
    $days_before = (int) $days_before;
    $skipLog = !empty($options['skip_log']);
    $isTest = !empty($options['test']);
    $skipAttachment = !empty($options['skip_attachment']);
    $drm_domain_renewal_last_error = null;
    $detail = comDetail($com_id);
    $company = comData($com_id);
    $customerName = !empty($detail['name']) ? $detail['name'] : ($company['cname'] ?? 'Customer');
    $emailTo = !empty($detail['email']) ? trim($detail['email']) : '';

    if ($emailTo === '' || !filter_var($emailTo, FILTER_VALIDATE_EMAIL)) {
        if (!$skipLog) {
            foreach ($products as $p) {
                domainRenewalReminderLogInsert($p, $days_before, $emailTo, null, 'failed', 'Missing or invalid company email');
            }
        }
        return false;
    }

    $domainLines = [];
    foreach ($products as $p) {
        $label = $p['domain_name'];
        if (!empty($p['pro_type']) && $p['pro_type'] !== 'domain') {
            $label .= ' (' . ucfirst($p['pro_type']) . ')';
        }
        $domainLines[] = $label . ' — Expiry: ' . date('d/m/Y', strtotime($p['end_date']));
    }
    $domainBlock = implode('<br>', array_map('htmlspecialchars', $domainLines));
    $serviceWord = count($products) > 1 ? 'all' : 'one';

    $body = '<p>Dear ' . htmlspecialchars($customerName) . ',</p>
<p>This is a friendly reminder that ' . $serviceWord . ' of your domain, web hosting, and SSL certificate are due for renewal soon for:</p>
<p>' . $domainBlock . '</p>
<p>Kindly find the attached renewal proposal and arrange the payment on time to avoid any service interruption or website downtime.</p>
<p>For renewal assistance, please feel free to contact us.</p>
<p>Best regards,<br>Support Team<br>UAN +92-334-8086611</p>';
    if ($isTest) {
        $body = '<p><em>[TEST — manual send, not counted in renewal cron log]</em></p>' . $body;
    }

    $invoice_id = domainRenewalLatestInvoiceId($com_id);
    $pdfPath = (!$skipAttachment && $invoice_id) ? domainRenewalFetchInvoicePdfPath($invoice_id) : null;

    $mail = new PHPMailer(true);
    $sent = false;
    $error = null;

    try {
        $mail->SMTPDebug = false;
        $mail->isSMTP();
        $mail->Host = 'mail.webexcels.pk';
        $mail->SMTPAuth = true;
        $mail->Username = 'support@webexcels.pk';
        $mail->Password = 'SRh9w,=%QNkzyK1F';
        $mail->SMTPSecure = PHPMailer::ENCRYPTION_STARTTLS;
        $mail->Port = 587;
        $mail->setFrom('support@webexcels.pk', 'Web Excels Support');
        $mail->addReplyTo('support@webexcels.pk', 'Support');
        $mail->addAddress($emailTo, $customerName);
        $mail->isHTML(true);
        $mail->Subject = ($isTest ? '[TEST] ' : '') . 'Renewal Reminder: Domain, Hosting & SSL Certificate';
        $mail->Body = $body;
        if ($pdfPath && is_readable($pdfPath)) {
            $mail->addAttachment($pdfPath, 'Renewal_Proposal_Invoice_' . $invoice_id . '.pdf');
        }
        $mail->send();
        $sent = true;
    } catch (Exception $e) {
        $error = $mail->ErrorInfo ?: $e->getMessage();
        $drm_domain_renewal_last_error = $error;
    }

    if ($pdfPath && is_file($pdfPath)) {
        @unlink($pdfPath);
    }

    if (!$skipLog) {
        foreach ($products as $p) {
            domainRenewalReminderLogInsert(
                $p,
                $days_before,
                $emailTo,
                $invoice_id,
                $sent ? 'sent' : 'failed',
                $error
            );
        }
    }

    return $sent;
}

function drm_run_domain_renewal_reminder_cron()
{
    $summary = ['sent' => 0, 'skipped' => 0, 'failed' => 0];

    foreach (domainRenewalReminderIntervals() as $days) {
        $products = domainRenewalProductsDueInDays($days);
        if (!$products) {
            continue;
        }

        $byCompany = [];
        foreach ($products as $p) {
            if (domainRenewalReminderWasSent($p['sell_id'], (int) ($p['product_key_id'] ?? 0), $p['end_date'], $days)) {
                $summary['skipped']++;
                continue;
            }
            $byCompany[(int) $p['com_id']][] = $p;
        }

        foreach ($byCompany as $com_id => $items) {
            if (!$items) {
                continue;
            }
            $ok = drm_send_domain_renewal_reminder_email($com_id, $items, $days);
            if ($ok) {
                $summary['sent']++;
            } else {
                $summary['failed']++;
            }
        }
    }

    return $summary;
}
