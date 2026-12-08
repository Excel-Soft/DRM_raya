<?php
include(__DIR__ . "/../../func.php");
use PHPMailer\PHPMailer\PHPMailer;
use PHPMailer\PHPMailer\Exception;

require __DIR__ . '/../../../assets/PHPMailer/PHPMailer/src/Exception.php';
require __DIR__ . '/../../../assets/PHPMailer/PHPMailer/src/PHPMailer.php';
require __DIR__ . '/../../../assets/PHPMailer/PHPMailer/src/SMTP.php';

$quedates = AutoQueSystemDate();
$dates = explode("/", $quedates);
$start = $dates[0];
$end = $dates[1];
$datetime = date('Y-m-d h:i:s');
$query = "SELECT * FROM webxl_verify_gm WHERE acc_disc_status = 'Pending' AND create_request < DATE_SUB(NOW(), INTERVAL 48 HOUR) AND webxl_behalf IS NULL";
$runu = mysqli_query($con, $query);
$cot = mysqli_num_rows($runu);

if ($cot > 0) {
    $mail = new PHPMailer(true);
    //Server settings
    $mail->SMTPDebug = false;                      //Enable verbose debug output
    $mail->isSMTP();                                            //Send using SMTP
    $mail->Host = 'mail.webexcels.pk';                     //Set the SMTP server to send through
    $mail->SMTPAuth = false;                                   //Enable SMTP authentication
    $mail->Username = 'support@webexcels.pk';                     //SMTP username
    $mail->Password = 'SRh9w,=%QNkzyK1F';                               //SMTP password
    // $mail->SMTPSecure = PHPMailer::ENCRYPTION_SMTPS;            //Enable implicit TLS encryption
    $mail->SMTPAutoTLS = false;
    $mail->SMTPSecure = false;         //Enable implicit TLS encryption
    $mail->Port = 25;                                     //TCP port to connect to; use 587 if you have set `SMTPSecure = PHPMailer::ENCRYPTION_STARTTLS`
    //Recipients
    $mail->setFrom('support@webexcels.pk', 'Pending Gm From Account');
    // $mail->addAddress('afaq@webexcels.com');

    $mail->addAddress('info@webexcels.com');
    $mail->addAddress('hurrabbas@webexcels.com');
    $mail->addAddress('mubashir@webexcels.com');
    $mail->addAddress('kashif@webexcels.com');
    $mail->addAddress('arslanlhr@webexcels.com');
    // $mail->addAddress('arslan@webexcels.com');
    $mail->addReplyTo('support@webexcels.pk', 'Replay');
    $mail->CharSet = 'UTF-8';
    $mail->isHTML(true);                                  //Set email format to HTML
    $mail->Subject = 'Pending Gm From Account';

    $qury1 = "INSERT INTO `webxl_penalty` (`user_id`, `head`, `amount`, `confirm`, `date`) VALUES ('54191','Gm Pending Ac','200','Pending','$datetime')";
    $run1 = mysqli_query($con, $qury1);

    $mail->Body = 'Attention To All Team Members, <br>
                    
                    Hi there! We are sorry to inform you that our response time has been delayed by more than 48 hours. <br>
					<br>';
    $mail->Body .= '
                     <table class="table align-middle table-nowrap" border="1">
                     						<thead>
                                                <tr class="bg-info">
                                                    <th>#</th>
                                                    <th>Date</th>
                                                    <th>Comapny</th>
                                                    <th>Package</th>
                                                    <th>Person</th>
                                                    <th>Dollar</th>
                                                    <th>Pkr</th>
                                                    
                                               
                                                </tr>
                                            </thead>
                                                        <tbody>';
    $n = 0;
    $Total = 0;
    $query = "SELECT * FROM webxl_verify_gm WHERE acc_disc_status = 'Pending' AND create_request < DATE_SUB(NOW(), INTERVAL 48 HOUR) AND webxl_behalf IS NULL";
    $runu = mysqli_query($con, $query);
    while ($row = mysqli_fetch_assoc($runu)) {
        $n++;
        $Total = $Total + $row['price'];
        $TotalPkr = $Total + $row['amount'];
        $mail->Body .= '<tr>
                                                                <td>
                                                                   ' . $n . '
                                                                </td>

                                                                <td>
                                                                  ' . date('d M Y', strtotime($row['create_request'])) . '
                                                                      
                                                                   
                                                                </td>

                                                                <td>
                                                                     ' . comname($row['com_id']) . '
                                                                </td>
                                                                  <td>
                                                                     ' . $row['package'] . '
                                                                </td>
 																<td>
                                                                    ' . username($row['user_id']) . '
                                                                </td>
                                                                <td>
                                                                    $ ' . $row['price'] . '
                                                                </td>
                                                                <td> ' . $row['amount'] . '</td>
                                                           </tr>';
    }



    $mail->Body .= '</tbody>
    <tr>
       <td><b>Total</b> </td><td></td><td></td><td></td><td></td><td> <b>$ ' . $Total . '</b></td>  <td> <b>' . $TotalPkr . '</b></td>
     </tr>
    </table>';

    $mail->Body .= '<br>
					Thank you for your prompt attention to this matter.
					 <br>';
    $temp = $mail->Body;

    if (!$mail->Send()) {
        echo "Mailer Error: " . $mail->ErrorInfo;
    } else {

        // return 'send';
        echo "Send Email";
    }


}

?>