<?php
include(__DIR__ ."/../func.php");
use PHPMailer\PHPMailer\PHPMailer;
use PHPMailer\PHPMailer\Exception;

require __DIR__ .'/../../assets/PHPMailer/PHPMailer/src/Exception.php';
require __DIR__ .'/../../assets/PHPMailer/PHPMailer/src/PHPMailer.php';
require __DIR__ .'/../../assets/PHPMailer/PHPMailer/src/SMTP.php';

            

                $mail = new PHPMailer(true);
                    //Server settings
                    $mail->SMTPDebug = false;                      //Enable verbose debug output
                    $mail->isSMTP();                                            //Send using SMTP
                    $mail->Host       = 'mail.webexcels.pk';                     //Set the SMTP server to send through
                    $mail->SMTPAuth   = false;                                   //Enable SMTP authentication
                    $mail->Username   = 'support@webexcels.pk';                     //SMTP username
                    $mail->Password   = 'SRh9w,=%QNkzyK1F';                               //SMTP password
                    // $mail->SMTPSecure = PHPMailer::ENCRYPTION_SMTPS;            //Enable implicit TLS encryption
                    $mail->SMTPAutoTLS = false;
					$mail->SMTPSecure = false;         //Enable implicit TLS encryption
    				$mail->Port       = 25;                                     //TCP port to connect to; use 587 if you have set `SMTPSecure = PHPMailer::ENCRYPTION_STARTTLS`
                    //Recipients
                    $mail->setFrom('support@webexcels.pk', 'Daily Project Report P&P');
 					$mail->addReplyTo('support@webexcels.pk' , 'Replay');

					$recipients = array(
   					'farhat@webexcels.com' => 'farhat',
   					'rizwan@webexcels.com' => 'rizwan',
   					'info@webexcels.com' => 'Webexcels official mail',
   						// ..
						);
					foreach($recipients as $email => $name)
					{
   					$mail->addAddress($email);
					}
                    // $mail->addEmbeddedImage('img/webxl-logo.png', 'webxl_logo');



                    //Content
                    $mail->isHTML(true);                                  //Set email format to HTML
                    $mail->Subject = 'Daily Project Report P&P';
	$start =  date('Y-m-d');
	$end =  date('Y-m-d');
    $dep_id = 9;
$mail->Body = '<div style="display: grid;grid-template-columns: repeat( 2 , 1fr );justify-items: stretch;align-items: start;gap:10px;padding:10px;">
																 <!--  Delay Projects -->
                                                                    <div style="width: 100%;">
         															   <table style="border-collapse: collapse; width: 100%;">
         															   <tr>
         															       <td colspan="5" style="background-color: #FF0000; color: white; font-size: 16px; text-align: center; padding: 10px;">
         															           <span class="tableHeading">Delay Projects ('.COUNT(json_decode(all_pms_dash_delay_projects_date($start,$end,$dep_id))).')</span>
         															       </td>
         															   </tr>
                                                                            <tr style="background-color: #eee;">
                                                                                <th style="padding:5px 8px; font-weight: 600; border: 1px solid gainsboro;font-size:16px;text-align:left;">S.No</th>
                                                                                <th style="padding:5px 8px; font-weight: 600; border: 1px solid gainsboro;font-size:16px;text-align:left;">Company Name</th>
                                                                                <th style="padding:5px 8px; font-weight: 600; border: 1px solid gainsboro;font-size:16px;text-align:left;">Project</th>
                                                                                <th style="padding:5px 8px; font-weight: 600; border: 1px solid gainsboro;font-size:16px;text-align:left;">Date</th>
                                                                            </tr>
                                                                        <tbody>';
                                    								
                                    								    $i=0; 
                                    								    $compines = json_decode(all_pms_dash_delay_projects_date($start,$end,$dep_id));
                                    								    foreach($compines as $list){
                                    								       
                                    								            $i++;
                                    								    
                                    								    
                                                                            $mail->Body .= '<tr>
                                                                                <td style="font-size: 14px; padding: 5px 8px; border: 1px solid gainsboro;font-weight: 500; text-align: start; white-space: nowrap;">'.$i.'</td>
                                                                                <td style="font-size: 14px; padding: 5px 8px; border: 1px solid gainsboro;font-weight: 500; text-align: start; white-space: nowrap;">'.comname($list->com_id).'</td>
                                                                                <td style="font-size: 14px; padding: 5px 8px; border: 1px solid gainsboro;font-weight: 500; text-align: start; white-space: nowrap;">'.$list->project.'</td>
                                                                                <td style="font-size: 14px; padding: 5px 8px; border: 1px solid gainsboro;font-weight: 500; text-align: start; white-space: nowrap;">'.datef($list->new_end_date).'</td>
                                                                            </tr>';
                                                                           } 
                                                                        $mail->Body .= '</tbody>
          															</table>
        														</div>   
															   <!-- attendance report -->
															   <div style="width: 100%;">
															          <table style="border-collapse: collapse; width: 100%;">
															            <tr>
															                <td colspan="5" style="background-color: #018b4d; color: white; font-size: 16px; text-align: center; padding: 10px;">
															                    <span >Drm Attendance Report ('.COUNT(json_decode(all_pms_dash_log_history_date($start,$end,$dep_id))).')</span>
															                </td>
															            </tr>
															            <tr style="background-color: #eee;">
															               <th style="padding:5px 8px; font-weight: 600; border: 1px solid gainsboro;font-size:16px;text-align:left;">S.No</th>
															               <th style="padding:5px 8px; font-weight: 600; border: 1px solid gainsboro;font-size:16px;text-align:left;">Name</th>
															               <th style="padding:5px 8px; font-weight: 600; border: 1px solid gainsboro;font-size:16px;text-align:left;">Date</th>
															             </tr>
															            <tbody>';
															                                    								            
															              $i=0; 
															              $compines = json_decode(all_pms_dash_log_history_date($start,$end,$dep_id));
															              foreach($compines as $list){
															              $i++;
															             $mail->Body .= '<tr style="background-color: '.($i % 2 == 0 ? '#f8f9fa' : '#ffffff').';">
															                 <td style="font-size: 14px; padding: 5px 8px; border: 1px solid gainsboro;font-weight: 500; text-align: start; white-space: nowrap;">'.$i.'</td>
															                 <td style="font-size: 14px; padding: 5px 8px; border: 1px solid gainsboro;font-weight: 500; text-align: start; white-space: nowrap;">'.$list->name.'</td>
															                 <td style="font-size: 14px; padding: 5px 8px; border: 1px solid gainsboro;font-weight: 500; text-align: start; white-space: nowrap;">'.datet($list->log_date).'</td>
															             </tr>';
															           }
															          $mail->Body .= '</tbody>
															          </table>
															        </div>
         															<!-- total revieved -->
         															 <div style="width: 100%;">
         															   <table style="border-collapse: collapse; width: 100%;">
         															   <tr>
         															       <td colspan="5" style="background-color: #018b4d; color: white; font-size: 16px; text-align: center; padding: 10px;">
         															           <span class="tableHeading">Total Recieved ('.COUNT(json_decode(all_pms_dash_date($start,$end,$dep_id))).')</span>
         															       </td>
         															   </tr>
                                                                            <tr style="background-color: #eee;">
                                                                                <th style="padding:5px 8px; font-weight: 600; border: 1px solid gainsboro;font-size:16px;text-align:left;">S.No</th>
                                                                                <th style="padding:5px 8px; font-weight: 600; border: 1px solid gainsboro;font-size:16px;text-align:left;">Company Name</th>
                                                                                <th style="padding:5px 8px; font-weight: 600; border: 1px solid gainsboro;font-size:16px;text-align:left;">Project</th>
                                                                                <th style="padding:5px 8px; font-weight: 600; border: 1px solid gainsboro;font-size:16px;text-align:left;">Date</th>
                                                                            </tr>
                                                                        <tbody>';
                                    								         
                                    								    $i=0; 
                                    								    $compines = json_decode(all_pms_dash_date($start,$end,$dep_id));
                                    								    foreach($compines as $list){
                                    								       
                                    								            $i++;
                                    								    
                                    								  
                                                                           $mail->Body .= '<tr>
                                                                                <td style="font-size: 14px; padding: 5px 8px; border: 1px solid gainsboro;font-weight: 500; text-align: start; white-space: nowrap;">'.$i.'</td>
                                                                                <td style="font-size: 14px; padding: 5px 8px; border: 1px solid gainsboro;font-weight: 500; text-align: start; white-space: nowrap;">'.comname($list->com_id).'</td>
                                                                                <td style="font-size: 14px; padding: 5px 8px; border: 1px solid gainsboro;font-weight: 500; text-align: start; white-space: nowrap;">'.$list->product.'</td>
                                                                                <td style="font-size: 14px; padding: 5px 8px; border: 1px solid gainsboro;font-weight: 500; text-align: start; white-space: nowrap;">'.datet($list->upload_doc).'</td>
                                                                            </tr>';
                                                                            }  
                                                                        $mail->Body .= '</tbody>
          															</table>
        														</div>
        														<!-- total unapproved -->
         															 <div style="width: 100%;">
         															   <table style="border-collapse: collapse; width: 100%;">
         															   <tr>
         															       <td colspan="5" style="background-color: #018b4d; color: white; font-size: 16px; text-align: center; padding: 10px;">
         															           <span class="tableHeading">Total Un-Approved ('.COUNT(json_decode(all_pms_dash_un_approval_date($start,$end,$dep_id))).')</span>
         															       </td>
         															   </tr>
                                                                            <tr style="background-color: #eee;">
                                                                                <th style="padding:5px 8px; font-weight: 600; border: 1px solid gainsboro;font-size:16px;text-align:left;">S.No</th>
                                                                                <th style="padding:5px 8px; font-weight: 600; border: 1px solid gainsboro;font-size:16px;text-align:left;">Company Name</th>
                                                                                <th style="padding:5px 8px; font-weight: 600; border: 1px solid gainsboro;font-size:16px;text-align:left;">Project</th>
                                                                                <th style="padding:5px 8px; font-weight: 600; border: 1px solid gainsboro;font-size:16px;text-align:left;">Date</th>
                                                                            </tr>
                                                                        <tbody>';
                                    								          
                                    								    $i=0; 
                                    								    $compines = json_decode(all_pms_dash_un_approval_date($start,$end,$dep_id));
                                    								    foreach($compines as $list){
                                    								       
                                    								            $i++;
                                    								    
                                    								 
                                                                          $mail->Body .= '  <tr>
                                                                                <td style="font-size: 14px; padding: 5px 8px; border: 1px solid gainsboro;font-weight: 500; text-align: start; white-space: nowrap;">'.$i.'</td>
                                                                                <td style="font-size: 14px; padding: 5px 8px; border: 1px solid gainsboro;font-weight: 500; text-align: start; white-space: nowrap;">'.comname($list->com_id).'</td>
                                                                                <td style="font-size: 14px; padding: 5px 8px; border: 1px solid gainsboro;font-weight: 500; text-align: start; white-space: nowrap;">'.$list->product.'</td>
                                                                                <td style="font-size: 14px; padding: 5px 8px; border: 1px solid gainsboro;font-weight: 500; text-align: start; white-space: nowrap;">'.datef($list->upload_doc).'</td>
                                                                            </tr>';
                                                                           } 
                                                                       $mail->Body .= ' </tbody>
          															</table>
        														</div>
                                                                <!-- total approved -->
         															 <div style="width: 100%;">
         															   <table style="border-collapse: collapse; width: 100%;">
         															   <tr>
         															       <td colspan="5" style="background-color: #018b4d; color: white; font-size: 16px; text-align: center; padding: 10px;">
         															           <span class="tableHeading">Total Approved ('.COUNT(json_decode(all_pms_dash_approval_date($start,$end,$dep_id))).')</span>
         															       </td>
         															   </tr>
                                                                            <tr style="background-color: #eee;">
                                                                                <th style="padding:5px 8px; font-weight: 600; border: 1px solid gainsboro;font-size:16px;text-align:left;">S.No</th>
                                                                                <th style="padding:5px 8px; font-weight: 600; border: 1px solid gainsboro;font-size:16px;text-align:left;">Company Name</th>
                                                                                <th style="padding:5px 8px; font-weight: 600; border: 1px solid gainsboro;font-size:16px;text-align:left;">Project</th>
                                                                                <th style="padding:5px 8px; font-weight: 600; border: 1px solid gainsboro;font-size:16px;text-align:left;">Date</th>
                                                                            </tr>
                                                                        <tbody>';
                                    								    
                                    								    $i=0; 
                                    								    $compines = json_decode(all_pms_dash_approval_date($start,$end,$dep_id));
                                    								    foreach($compines as $list){
                                    								       
                                    								            $i++;
                                    								    
                                    								   
                                                                            $mail->Body .= '<tr>
                                                                                <td style="font-size: 14px; padding: 5px 8px; border: 1px solid gainsboro;font-weight: 500; text-align: start; white-space: nowrap;">'.$i.'</td>
                                                                                <td style="font-size: 14px; padding: 5px 8px; border: 1px solid gainsboro;font-weight: 500; text-align: start; white-space: nowrap;">'.comname($list->com_id).'</td>
                                                                                <td style="font-size: 14px; padding: 5px 8px; border: 1px solid gainsboro;font-weight: 500; text-align: start; white-space: nowrap;">'.$list->product.'</td>
                                                                                <td style="font-size: 14px; padding: 5px 8px; border: 1px solid gainsboro;font-weight: 500; text-align: start; white-space: nowrap;">'.datef($list->vfy_date).'</td>
                                                                            </tr>';
                                                                           } 
                                                                       $mail->Body .= ' </tbody>
          															</table>
        														</div>  
                                                                <!-- total running -->
         															 <div style="width: 100%;">
         															   <table style="border-collapse: collapse; width: 100%;">
         															   <tr>
         															       <td colspan="5" style="background-color: #018b4d; color: white; font-size: 16px; text-align: center; padding: 10px;">
         															           <span class="tableHeading">Total Running ('.COUNT(json_decode(all_pms_dash_running_date($start,$end,$dep_id))).')</span>
         															       </td>
         															   </tr>
                                                                            <tr style="background-color: #eee;">
                                                                                <th style="padding:5px 8px; font-weight: 600; border: 1px solid gainsboro;font-size:16px;text-align:left;">S.No</th>
                                                                                <th style="padding:5px 8px; font-weight: 600; border: 1px solid gainsboro;font-size:16px;text-align:left;">Company Name</th>
                                                                                <th style="padding:5px 8px; font-weight: 600; border: 1px solid gainsboro;font-size:16px;text-align:left;">Project</th>
                                                                                <th style="padding:5px 8px; font-weight: 600; border: 1px solid gainsboro;font-size:16px;text-align:left;">Date</th>
                                                                            </tr>
                                                                        <tbody>';
                                    								     
                                    								    $i=0; 
                                    								    $compines = json_decode(all_pms_dash_running_date($start,$end,$dep_id));
 																		usort($compines, function($a, $b) {
 																		       return strcmp($a->project, $b->project);
 																		   });
																		$current_project = null;
																		$project_counts = [];
    																	foreach ($compines as $list) {
    																	    if (!isset($project_counts[$list->project])) {
    																	        $project_counts[$list->project] = 0;
    																	    }
    																	    $project_counts[$list->project]++;
    																	}
                                    								    foreach($compines as $list){
                                    								          if ($list->project !== $current_project) {
            																	// Close previous section (if exists)
            																	if ($current_project !== null) {
            																	    echo "";
            																	}
            																	// Start new section
            																	$current_project = $list->project;
                                                                            $mail->Body .='<tr><th class="text-nowrap"></th><th scope="row" colspan="3" class="text-info">'.strtoupper($list->project).' ('.$project_counts[$list->project].')</th> </tr>';
                                                                            }
                                    								            $i++;
                                    								    
                                    								    
                                                                            $mail->Body .= '<tr>
                                                                                <td style="font-size: 14px; padding: 5px 8px; border: 1px solid gainsboro;font-weight: 500; text-align: start; white-space: nowrap;">'.$i.'</td>
                                                                                <td style="font-size: 14px; padding: 5px 8px; border: 1px solid gainsboro;font-weight: 500; text-align: start; white-space: nowrap;">'.comname($list->com_id).'</td>
                                                                                <td style="font-size: 14px; padding: 5px 8px; border: 1px solid gainsboro;font-weight: 500; text-align: start; white-space: nowrap;">'.$list->project.'</td>
                                                                                <td style="font-size: 14px; padding: 5px 8px; border: 1px solid gainsboro;font-weight: 500; text-align: start; white-space: nowrap;">'.datef($list->assign_date).'</td>
                                                                            </tr>';
                                                                            } 
                                                                        $mail->Body .= '</tbody>
          															</table>
        														</div> 
                                                                <!-- QA Recieved -->
                                                                    <div style="width: 100%;">
         															   <table style="border-collapse: collapse; width: 100%;">
         															   <tr>
         															       <td colspan="5" style="background-color: #018b4d; color: white; font-size: 16px; text-align: center; padding: 10px;">
         															           <span class="tableHeading">QA Recieved ('.COUNT(json_decode(all_pms_dash_send_qa_date($start,$end,$dep_id))).')</span>
         															       </td>
         															   </tr>
                                                                            <tr style="background-color: #eee;">
                                                                                <th style="padding:5px 8px; font-weight: 600; border: 1px solid gainsboro;font-size:16px;text-align:left;">S.No</th>
                                                                                <th style="padding:5px 8px; font-weight: 600; border: 1px solid gainsboro;font-size:16px;text-align:left;">Company Name</th>
                                                                                <th style="padding:5px 8px; font-weight: 600; border: 1px solid gainsboro;font-size:16px;text-align:left;">Project</th>
                                                                                <th style="padding:5px 8px; font-weight: 600; border: 1px solid gainsboro;font-size:16px;text-align:left;">Date</th>
                                                                            </tr>
                                                                        <tbody>';
                                    								  
                                    								    $i=0; 
                                    								    $compines = json_decode(all_pms_dash_send_qa_date($start,$end,$dep_id));
                                    								    foreach($compines as $list){
                                    								       
                                    								            $i++;
                                    								    
                                    								   
                                                                            $mail->Body .= '<tr>
                                                                                <td style="font-size: 14px; padding: 5px 8px; border: 1px solid gainsboro;font-weight: 500; text-align: start; white-space: nowrap;">'.$i.'</td>
                                                                                <td style="font-size: 14px; padding: 5px 8px; border: 1px solid gainsboro;font-weight: 500; text-align: start; white-space: nowrap;">'.comname($list->com_id).'</td>
                                                                                <td style="font-size: 14px; padding: 5px 8px; border: 1px solid gainsboro;font-weight: 500; text-align: start; white-space: nowrap;">'.$list->project.'</td>
                                                                                <td style="font-size: 14px; padding: 5px 8px; border: 1px solid gainsboro;font-weight: 500; text-align: start; white-space: nowrap;">'.datef($list->mng_date).'</td>
                                                                            </tr>';
                                                                           } 
                                                                       $mail->Body .= ' </tbody>
          															</table>
        														</div> 
                                                                <!-- QA Approved -->
                                                                    <div style="width: 100%;">
         															   <table style="border-collapse: collapse; width: 100%;">
         															   <tr>
         															       <td colspan="5" style="background-color: #018b4d; color: white; font-size: 16px; text-align: center; padding: 10px;">
         															           <span class="tableHeading">QA Approved ('.COUNT(json_decode(all_pms_dash_send_qa_approved_date($start,$end,$dep_id))).')</span>
         															       </td>
         															   </tr>
                                                                            <tr style="background-color: #eee;">
                                                                                <th style="padding:5px 8px; font-weight: 600; border: 1px solid gainsboro;font-size:16px;text-align:left;">S.No</th>
                                                                                <th style="padding:5px 8px; font-weight: 600; border: 1px solid gainsboro;font-size:16px;text-align:left;">Company Name</th>
                                                                                <th style="padding:5px 8px; font-weight: 600; border: 1px solid gainsboro;font-size:16px;text-align:left;">Project</th>
                                                                                <th style="padding:5px 8px; font-weight: 600; border: 1px solid gainsboro;font-size:16px;text-align:left;">Date</th>
                                                                            </tr>
                                                                        <tbody>';
                                    								     
                                    								    $i=0; 
                                    								    $compines = json_decode(all_pms_dash_send_qa_approved_date($start,$end,$dep_id));
                                    								    foreach($compines as $list){
                                    								       
                                    								            $i++;
                                    								    
                                    								  
                                                                            $mail->Body .= '<tr style="background-color: #eee;">
                                                                                <td style="font-size: 14px; padding: 5px 8px; border: 1px solid gainsboro;font-weight: 500; text-align: start; white-space: nowrap;">'.$i.'</td>
                                                                                <td style="font-size: 14px; padding: 5px 8px; border: 1px solid gainsboro;font-weight: 500; text-align: start; white-space: nowrap;">'.comname($list->com_id).'</td>
                                                                                <td style="font-size: 14px; padding: 5px 8px; border: 1px solid gainsboro;font-weight: 500; text-align: start; white-space: nowrap;">'.$list->project.'</td>
                                                                                <td style="font-size: 14px; padding: 5px 8px; border: 1px solid gainsboro;font-weight: 500; text-align: start; white-space: nowrap;">'.datef($list->qa_date).'</td>
                                                                            </tr>';
                                                                            } 
                                                                        $mail->Body .= '</tbody>
          															</table>
        														</div> 
                                                                 <!-- QA Reject / Changing -->
                                                                    <div style="width: 100%;">
         															   <table style="border-collapse: collapse; width: 100%;">
         															   <tr>
         															       <td colspan="5" style="background-color: #018b4d; color: white; font-size: 16px; text-align: center; padding: 10px;">
         															           <span class="tableHeading">QA Reject / Changing ('.COUNT(json_decode(all_pms_dash_send_qa_not_approved_date($start,$end,$dep_id))).')</span>
         															       </td>
         															   </tr>
                                                                            <tr style="background-color: #eee;">
                                                                                <th style="padding:5px 8px; font-weight: 600; border: 1px solid gainsboro;font-size:16px;text-align:left;">S.No</th>
                                                                                <th style="padding:5px 8px; font-weight: 600; border: 1px solid gainsboro;font-size:16px;text-align:left;">Company Name</th>
                                                                                <th style="padding:5px 8px; font-weight: 600; border: 1px solid gainsboro;font-size:16px;text-align:left;">Project</th>
                                                                                <th style="padding:5px 8px; font-weight: 600; border: 1px solid gainsboro;font-size:16px;text-align:left;">Date</th>
                                                                            </tr>
                                                                        <tbody>';
                                    								   
                                    								    $i=0; 
                                    								    $compines = json_decode(all_pms_dash_send_qa_not_approved_date($start,$end,$dep_id));
                                    								    foreach($compines as $list){
                                    								       
                                    								            $i++;
                                    								    
                                    								   
                                                                            $mail->Body .= '<tr>
                                                                                <td style="font-size: 14px; padding: 5px 8px; border: 1px solid gainsboro;font-weight: 500; text-align: start; white-space: nowrap;">'.$i.'</td>
                                                                                <td style="font-size: 14px; padding: 5px 8px; border: 1px solid gainsboro;font-weight: 500; text-align: start; white-space: nowrap;">'.comname($list->com_id).'</td>
                                                                                <td style="font-size: 14px; padding: 5px 8px; border: 1px solid gainsboro;font-weight: 500; text-align: start; white-space: nowrap;">'.$list->project.'</td>
                                                                                <td style="font-size: 14px; padding: 5px 8px; border: 1px solid gainsboro;font-weight: 500; text-align: start; white-space: nowrap;">'.datef($list->qa_date).'</td>
                                                                            </tr>';
                                                                            } 
                                                                        $mail->Body .= '</tbody>
          															</table>
        														</div> 
                                                                
                                                                 <!--  Total Completed Projects -->
                                                                    <div style="width: 100%;">
         															   <table style="border-collapse: collapse; width: 100%;">
         															   <tr>
         															       <td colspan="5" style="background-color: #018b4d; color: white; font-size: 16px; text-align: center; padding: 10px;">
         															           <span class="tableHeading">Total Completed Projects ('.COUNT(json_decode(all_pms_dash_send_vfy_approved_date($start,$end,$dep_id))).')</span>
         															       </td>
         															   </tr>
                                                                            <tr style="background-color: #eee;">
                                                                                <th style="padding:5px 8px; font-weight: 600; border: 1px solid gainsboro;font-size:16px;text-align:left;">S.No</th>
                                                                                <th style="padding:5px 8px; font-weight: 600; border: 1px solid gainsboro;font-size:16px;text-align:left;">Company Name</th>
                                                                                <th style="padding:5px 8px; font-weight: 600; border: 1px solid gainsboro;font-size:16px;text-align:left;">Project</th>
                                                                                <th style="padding:5px 8px; font-weight: 600; border: 1px solid gainsboro;font-size:16px;text-align:left;">Date</th>
                                                                            </tr>
                                                                        <tbody>';
                                    								     
                                    								    $i=0; 
                                    								    $compines = json_decode(all_pms_dash_send_vfy_approved_date($start,$end,$dep_id));
                                    								    foreach($compines as $list){
                                    								       
                                    								            $i++;
                                    								    
                                    								   
                                                                           $mail->Body .= ' <tr>
                                                                                <td style="font-size: 14px; padding: 5px 8px; border: 1px solid gainsboro;font-weight: 500; text-align: start; white-space: nowrap;">'.$i.'</td>
                                                                                <td style="font-size: 14px; padding: 5px 8px; border: 1px solid gainsboro;font-weight: 500; text-align: start; white-space: nowrap;">'.comname($list->com_id).'</td>
                                                                                <td style="font-size: 14px; padding: 5px 8px; border: 1px solid gainsboro;font-weight: 500; text-align: start; white-space: nowrap;">'.$list->project.'</td>
                                                                                <td style="font-size: 14px; padding: 5px 8px; border: 1px solid gainsboro;font-weight: 500; text-align: start; white-space: nowrap;">'.datef($list->qa_date).'</td>
                                                                                <td style="font-size: 14px; padding: 5px 8px; border: 1px solid gainsboro;font-weight: 500; text-align: start; white-space: nowrap;">'.datef($list->fy_date).'</td>
                                                                            </tr>';
                                                                            } 
                                                                        $mail->Body .= '</tbody>
          															</table>
        														</div>   
                                                                 <!--  Total Compliant -->
                                                                    <div style="width: 100%;">
         															   <table style="border-collapse: collapse; width: 100%;">
         															   <tr>
         															       <td colspan="5" style="background-color: #018b4d; color: white; font-size: 16px; text-align: center; padding: 10px;">
         															           <span class="tableHeading">Total Compliant ('.COUNT(json_decode(all_pms_dash_compliant_received_date($start,$end,$dep_id))).')</span>
         															       </td>
         															   </tr>
                                                                            <tr style="background-color: #eee;">
                                                                                <th style="padding:5px 8px; font-weight: 600; border: 1px solid gainsboro;font-size:16px;text-align:left;">S.No</th>
                                                                                <th style="padding:5px 8px; font-weight: 600; border: 1px solid gainsboro;font-size:16px;text-align:left;">Company Name</th>
                                                                                <th style="padding:5px 8px; font-weight: 600; border: 1px solid gainsboro;font-size:16px;text-align:left;">Project</th>
                                                                                <th style="padding:5px 8px; font-weight: 600; border: 1px solid gainsboro;font-size:16px;text-align:left;">Date</th>
                                                                            </tr>
                                                                        <tbody>';
                                    								    
                                    								    $i=0; 
                                    								    $compines = json_decode(all_pms_dash_compliant_received_date($start,$end,$dep_id));
                                    								    foreach($compines as $list){
                                    								       
                                    								            $i++;
                                    								    
                                    								  
                                                                          $mail->Body .= '  <tr>
                                                                                <td style="font-size: 14px; padding: 5px 8px; border: 1px solid gainsboro;font-weight: 500; text-align: start; white-space: nowrap;">'.$i.'</td>
                                                                                <td style="font-size: 14px; padding: 5px 8px; border: 1px solid gainsboro;font-weight: 500; text-align: start; white-space: nowrap;">'.comname($list->com_id).'</td>
                                                                                <td style="font-size: 14px; padding: 5px 8px; border: 1px solid gainsboro;font-weight: 500; text-align: start; white-space: nowrap;">'.$list->priority.'</td>
                                                                                <td style="font-size: 14px; padding: 5px 8px; border: 1px solid gainsboro;font-weight: 500; text-align: start; white-space: nowrap;">'.datef($list->create_date).'</td>
                                                                            </tr>';
                                                                            } 
                                                                        $mail->Body .= '</tbody>
          															</table>
        														</div>    
                                                                 <!--  Total Resolved -->
                                                                    <div style="width: 100%;">
         															   <table style="border-collapse: collapse; width: 100%;">
         															   <tr>
         															       <td colspan="5" style="background-color: #018b4d; color: white; font-size: 16px; text-align: center; padding: 10px;">
         															           <span class="tableHeading">Resolved Compliant ('.COUNT(json_decode(all_pms_dash_compliant_resolved_date($start,$end,$dep_id))).')</span>
         															       </td>
         															   </tr>
                                                                            <tr style="background-color: #eee;">
                                                                                <th style="padding:5px 8px; font-weight: 600; border: 1px solid gainsboro;font-size:16px;text-align:left;">S.No</th>
                                                                                <th style="padding:5px 8px; font-weight: 600; border: 1px solid gainsboro;font-size:16px;text-align:left;">Company Name</th>
                                                                                <th style="padding:5px 8px; font-weight: 600; border: 1px solid gainsboro;font-size:16px;text-align:left;">Project</th>
                                                                                <th style="padding:5px 8px; font-weight: 600; border: 1px solid gainsboro;font-size:16px;text-align:left;">Date</th>
                                                                            </tr>
                                                                        <tbody>';
                                    								      
                                    								    $i=0; 
                                    								    $compines = json_decode(all_pms_dash_compliant_resolved_date($start,$end,$dep_id));
                                    								    foreach($compines as $list){
                                    								       
                                    								            $i++;
                                    								    
                                    								  
                                                                           $mail->Body .= ' <tr>
                                                                                <td style="font-size: 14px; padding: 5px 8px; border: 1px solid gainsboro;font-weight: 500; text-align: start; white-space: nowrap;">'.$i.'</td>
                                                                                <td style="font-size: 14px; padding: 5px 8px; border: 1px solid gainsboro;font-weight: 500; text-align: start; white-space: nowrap;">'.comname($list->com_id).'</td>
                                                                                <td style="font-size: 14px; padding: 5px 8px; border: 1px solid gainsboro;font-weight: 500; text-align: start; white-space: nowrap;">'.$list->priority.'</td>
                                                                                <td style="font-size: 14px; padding: 5px 8px; border: 1px solid gainsboro;font-weight: 500; text-align: start; white-space: nowrap;">'.datef($list->dep_resolved).'</td>
                                                                            </tr>';
                                                                            } 
                                                                        $mail->Body .= '</tbody>
          															</table>
        														</div>                                                                 
        
        </div>';
 if(!$mail->Send()){
      echo "Mailer Error: " . $mail->ErrorInfo;
   }else{
       return 'send';
   }  
        
?>