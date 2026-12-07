#!/usr/bin/python

import smtplib
import argparse
import base64
import sys
import os.path

from email.mime.text import MIMEText
from email.mime.multipart import MIMEMultipart
from email.mime.base import MIMEBase
#from email.MIMEText import MIMEText
#from email.Utils import COMMASPACE, formatdate
from email import encoders


parser = argparse.ArgumentParser(description='email send service version 1.0.')

parser.add_argument('-s','--subject', help='Subject',required=True)
parser.add_argument('-b','--body',help='Body', required=False)
parser.add_argument('-t','--to',help='To', required=True)
parser.add_argument('-f','--sender',help='From', required=False)
parser.add_argument('-a','--attachment',help='attachment', required=False)
parser.add_argument('-y','--attach_html',help='attach_html', required=False)
parser.add_argument('-c','--cc',help='cc', required=False)
parser.add_argument('-e','--bcc',help='bcc', required=False)
args = parser.parse_args()


msg = MIMEMultipart('mixed')
me="no_reply@airtel.com"
if args.sender is not None:
        me=args.sender
you=args.to
msg['From'] = me
msg['To'] = you
msg['Subject'] = args.subject
msg['Cc'] = args.cc
msg['Bcc'] = args.bcc

msgAlternative = MIMEMultipart('alternative')
msg.attach(msgAlternative)



if os.path.isfile(args.body):
        text_body = args.body
        body_file=open(text_body)
        msgText =MIMEText(body_file.read().encode("utf-8"),'plain','utf-8')

if not os.path.isfile(args.body):
        body = args.body
        msgText =MIMEText(body,'html')
        msgAlternative.attach(msgText)

if args.attach_html is not None:
        attach_html= args.attach_html
        html_file=open(attach_html)
        msgText1 =MIMEText(html_file.read(),'html')
if args.attachment is not None:
    for file_d in args.attachment.split(','):
        filename = file_d
        attachment = open(filename, "rb")
        basename=os.path.basename(filename)
        part = MIMEBase('application', 'octet-stream')
        part.set_payload((attachment).read())
        encoders.encode_base64(part)
        part.add_header('Content-Disposition', "attachment; filename= %s" % basename )
        msg.attach(part)

#if args.attachment is not None:
#       msg.attach(part)
if args.attach_html is not None:
        msgAlternative.attach(msgText1)
msgAlternative.attach(msgText)
receiver_emails = msg['To']
if(msg['Cc']):
    receiver_emails = receiver_emails + "," + msg['Cc']
if(msg['Bcc']):
    receiver_emails = receiver_emails + "," + msg['Bcc']
#s = smtplib.SMTP('10.56.131.58')
s = smtplib.SMTP('10.56.131.8')
s.sendmail(me, receiver_emails.split(","), msg.as_string())
s.quit()